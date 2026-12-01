import { prisma } from "@/lib/prisma"
import {
  assertEmbeddingEnv,
  assertLlmEnv,
  CHAT_MODEL,
  EMBEDDING_MODEL,
  GEMINI_VERIFIER_MODEL,
  getOpenAI,
  toVectorSql,
  withTransientRetry,
} from "./clients"
import type { TokenUsage } from "@/lib/llm/pricing"
import {
  chooseRoute,
  FIRST_TOKEN_TIMEOUT_MS,
  isConfusionSignal,
  manualRoute,
  ROUTE_FALLBACKS,
  ROUTE_LIMITS,
  ROUTE_TARGETS,
  type ManualProvider,
  type ModelTarget,
  type Route,
} from "@/lib/llm/route"
import { streamModel, type ImageInput } from "@/lib/llm/stream"
import { buildTutorSystem } from "@/lib/llm/tutor-prompt"
import { verifyAnswer, type Verdict } from "@/lib/llm/verify"
import { logModelUsage } from "@/lib/llm/usage"
import { getDueTopics, recordWeakTopic } from "./spaced-repetition"
import { getCourseStatusBlock } from "./course-status"

/**
 * Retrieval + routed answer pipeline.
 *
 * 1. Embed the user query (OpenAI).
 * 2. Query document_chunks (pgvector) via cosine-distance ORDER BY, filtered strictly by
 *    { userId, courseId } so a tenant only ever sees their own chunks.
 * 3. Load recent ChatMessage history from Postgres (conversational memory).
 * 4. Pick the model for this turn (lib/llm/route.ts) and stream its answer.
 * 5. On hard/visual turns, a second model reviews the answer; a specific error
 *    is appended to the reply as a visible note.
 * 6. Persist the user + assistant turns and log per-model usage.
 */

const DEFAULT_TOP_K = 5
// Cap conversational memory at the last 15 turns: enough for the model to
// "remember" the immediate past and pick up where the student left off,
// without overflowing the context window with the entire session history.
const DEFAULT_HISTORY_LIMIT = 15
const MAX_OUTPUT_TOKENS_STANDARD = 4096
const MAX_OUTPUT_TOKENS_HARD = 8192

export type RetrievedChunk = {
  text: string
  score: number
  documentId: string
  chunkIndex: number
  fileName: string
  uploadTimestamp: number
}

export type ChatTurn = {
  role: string
  content: string
}

/** Embed a single query string. */
async function embedQuery(query: string): Promise<number[]> {
  const openai = getOpenAI()
  const res = await withTransientRetry(() => openai.embeddings.create({ model: EMBEDDING_MODEL, input: query }))
  return res.data[0].embedding
}

type ChunkRow = {
  documentId: string
  chunkIndex: number
  text: string
  fileName: string
  uploadedAt: Date
  score: number
}

const FULL_DOCUMENT_CHUNK_CAP = 50
// Hebrew/English terms students actually use to name a specific piece of
// course material, each paired with a number ("תרגיל 6", "quiz 1").
const EXERCISE_NUMBER_RE = /(תרגול|תרגיל|מבחן|בוחן|שיעור|הרצאה|quiz|exercise|hw|lecture)\D{0,3}(\d+)/gi
const EXERCISE_CANON: Record<string, string> = {
  "תרגול": "ex", "תרגיל": "ex", exercise: "ex", hw: "ex",
  "מבחן": "quiz", "בוחן": "quiz", quiz: "quiz",
  "שיעור": "lec", "הרצאה": "lec", lecture: "lec",
}

/** "תרגיל 6" / "quiz1" -> "ex:6" / "quiz:1" — so "תרגול 6" and "תרגיל 6" (near-synonyms
 * students mix freely) match the same document, and a title like "תרגיל 6 - חדש"
 * still matches a message that just says "תרגיל 6" (plain substring matching
 * would miss that — the message is never a substring of the longer title). */
function extractExerciseKeys(text: string): Set<string> {
  const keys = new Set<string>()
  for (const m of text.matchAll(EXERCISE_NUMBER_RE)) {
    const prefix = EXERCISE_CANON[m[1].toLowerCase()] ?? m[1].toLowerCase()
    keys.add(`${prefix}:${m[2]}`)
  }
  return keys
}

/**
 * Which uploaded documents (if any) this message is clearly asking about by
 * name — "summarize תרגול 5", "what questions are in the second quiz file".
 * Two ways to match: the title appears verbatim in the message, or an
 * extracted (kind, number) key matches (handles title/message phrasing that
 * doesn't literally contain one another, e.g. "תרגיל 6 - חדש" vs "תרגיל 6").
 * Deliberately inclusive of duplicate titles (a student who re-uploaded the
 * same worksheet twice should get both copies' content, not a guess at
 * which one they meant).
 */
function findReferencedDocuments(
  message: string,
  documents: { id: string; title: string }[]
): { id: string; title: string }[] {
  const normMsg = message.toLowerCase()
  const msgKeys = extractExerciseKeys(message)
  return documents.filter((d) => {
    const normTitle = d.title.trim().toLowerCase()
    if (normTitle.length >= 3 && normMsg.includes(normTitle)) return true
    const titleKeys = extractExerciseKeys(d.title)
    for (const k of titleKeys) if (msgKeys.has(k)) return true
    return false
  })
}

/**
 * Retrieve context for a query, rigidly scoped to the tenant throughout
 * (`WHERE "userId" = ? AND "courseId" = ?` — every DocumentChunk row carries
 * both directly, see prisma/schema.prisma).
 *
 * Two complementary paths, not one:
 * 1. If the message names a specific uploaded file (findReferencedDocuments
 *    above), that document's chunks are fetched WHOLESALE (ordered, capped
 *    at FULL_DOCUMENT_CHUNK_CAP) — not ranked by similarity at all. A
 *    generic ANN top-K search answers "what's relevant to this question"
 *    well, but "summarize תרגול 5" isn't a relevance question — it needs
 *    the whole file, and a 15-chunk document would otherwise have ~10
 *    chunks silently missing from a "complete" summary (the same shape of
 *    bug as the document-inventory fix above, just for content instead of
 *    filenames).
 * 2. A smaller supplementary ANN search (pgvector HNSW, cosine distance)
 *    still runs for everything else — cross-referencing other material,
 *    or the entire result when no specific file was named.
 */
export async function retrieveContext(args: {
  userId: string
  courseId: string
  query: string
  topK?: number
}): Promise<{ chunks: RetrievedChunk[]; truncatedReferencedTitles: string[] }> {
  const { userId, courseId, query, topK = DEFAULT_TOP_K } = args

  const documents = await prisma.document.findMany({
    where: { userId, courseId, status: "indexed" },
    select: { id: true, title: true },
  })
  const referenced = findReferencedDocuments(query, documents)

  let fullChunks: RetrievedChunk[] = []
  const truncatedReferencedTitles: string[] = []
  if (referenced.length) {
    const referencedIds = referenced.map((d) => d.id)
    const [rows, totalCount] = await Promise.all([
      prisma.documentChunk.findMany({
        where: { userId, courseId, documentId: { in: referencedIds } },
        orderBy: [{ documentId: "asc" }, { chunkIndex: "asc" }],
        select: { documentId: true, chunkIndex: true, text: true, fileName: true, uploadedAt: true },
        take: FULL_DOCUMENT_CHUNK_CAP,
      }),
      prisma.documentChunk.count({ where: { userId, courseId, documentId: { in: referencedIds } } }),
    ])
    fullChunks = rows.map((r) => ({
      text: r.text,
      score: 1,
      documentId: r.documentId,
      chunkIndex: r.chunkIndex,
      fileName: r.fileName,
      uploadTimestamp: r.uploadedAt.getTime(),
    }))
    if (totalCount > rows.length) truncatedReferencedTitles.push(...referenced.map((d) => d.title))
  }

  // Smaller once a full document is already included (it already carries
  // most of the needed context); a small buffer above that so filtering out
  // chunks from an already-fully-included document still leaves `topK`
  // genuinely new ones from elsewhere.
  const supplementaryTopK = referenced.length ? Math.min(topK, 3) : topK
  const fetchLimit = supplementaryTopK + referenced.length * 5
  const vector = await embedQuery(query)
  const vectorSql = toVectorSql(vector)
  const similarityRows = await prisma.$queryRaw<ChunkRow[]>`
    SELECT "documentId", "chunkIndex", text, "fileName", "uploadedAt",
           1 - (embedding <=> ${vectorSql}::vector) AS score
    FROM document_chunks
    WHERE "userId" = ${userId} AND "courseId" = ${courseId}
    ORDER BY embedding <=> ${vectorSql}::vector
    LIMIT ${fetchLimit}
  `
  const referencedIdSet = new Set(referenced.map((d) => d.id))
  const similarityChunks = similarityRows
    .filter((row) => !referencedIdSet.has(row.documentId))
    .slice(0, supplementaryTopK)
    .map((row) => ({
      text: row.text,
      score: row.score,
      documentId: row.documentId,
      chunkIndex: row.chunkIndex,
      fileName: row.fileName,
      uploadTimestamp: row.uploadedAt.getTime(),
    }))

  return { chunks: [...fullChunks, ...similarityChunks], truncatedReferencedTitles }
}

const QUIZ_CHUNK_BUDGET = 30

/**
 * A representative sample spread across EVERY indexed document in the
 * course, not a similarity search. generateQuiz() (lib/rag/quiz.ts) used to
 * call retrieveContext() with the course name as the query — but a course
 * name's embedding doesn't meaningfully relate to specific content, so
 * "the chunks most similar to it" was a near-arbitrary sample that could
 * (and did) cluster around just one or two of many uploaded documents,
 * silently leaving the rest out of every generated quiz. This instead
 * fetches a roughly even share of chunks from each document — spaced across
 * each document's own length, not just its opening chunks — so a quiz can
 * actually draw on everything the student uploaded.
 */
export async function getBalancedCourseChunks(
  userId: string,
  courseId: string,
  budget = QUIZ_CHUNK_BUDGET
): Promise<RetrievedChunk[]> {
  const documents = await prisma.document.findMany({
    where: { userId, courseId, status: "indexed" },
    select: { id: true },
  })
  if (documents.length === 0) return []

  const perDoc = Math.max(1, Math.floor(budget / documents.length))
  const perDocument = await Promise.all(
    documents.map(async (doc) => {
      const totalChunks = await prisma.documentChunk.count({ where: { documentId: doc.id } })
      if (totalChunks === 0) return []
      const take = Math.min(perDoc, totalChunks)
      const indices = Array.from(new Set(Array.from({ length: take }, (_, i) => Math.floor((i * totalChunks) / take))))
      return prisma.documentChunk.findMany({
        where: { documentId: doc.id, chunkIndex: { in: indices } },
        select: { documentId: true, chunkIndex: true, text: true, fileName: true, uploadedAt: true },
        orderBy: { chunkIndex: "asc" },
      })
    })
  )

  return perDocument.flat().map((r) => ({
    text: r.text,
    score: 1,
    documentId: r.documentId,
    chunkIndex: r.chunkIndex,
    fileName: r.fileName,
    uploadTimestamp: r.uploadedAt.getTime(),
  }))
}

/** Recent conversational history for a chat session, oldest-first. */
export async function getRecentHistory(
  sessionId: string,
  limit = DEFAULT_HISTORY_LIMIT
): Promise<ChatTurn[]> {
  const messages = await prisma.chatMessage.findMany({
    where: { sessionId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { role: true, content: true },
  })
  return messages.reverse()
}

const WEAK_TOPICS_LIMIT = 5

/**
 * Topics due for proactive review right now, per the spaced-repetition
 * schedule (lib/rag/spaced-repetition.ts) fed by quiz misses
 * (lib/rag/quiz.ts) and chat confusion signals (ChatWeakSignal — see
 * parseWeakTopicSignal below). This is the whole "understanding
 * verification" feedback loop: no separate recommendation engine, just
 * surfacing struggles that are due back into the tutor's context so it can
 * proactively revisit them — "due" rather than merely "recent" so the same
 * miss isn't re-flagged every single turn, and so mastering it (a later
 * quiz success) actually stops it from resurfacing for a while.
 */
async function getWeakTopics(userId: string, courseId: string): Promise<string[]> {
  return getDueTopics(userId, courseId, WEAK_TOPICS_LIMIT)
}

const DOCUMENT_TITLES_LIMIT = 60

/**
 * Every indexed document's title for this (userId, courseId) — independent
 * of vector retrieval. `retrieveContext`'s topK (5 by default) only ever
 * returns the handful of chunks most similar to the CURRENT question, so a
 * student with many uploaded files asking a meta-question like "what
 * materials do I have?" would otherwise only ever see whichever few
 * documents happened to score highest for that embedding — not a memory
 * limit, just vector search answering a question it was never meant to
 * answer. This is a second, cheap, non-embedding query (title only, no
 * embedding/cost) so the model always has the complete, accurate file
 * inventory regardless of what the content-similarity search returns.
 */
async function getDocumentTitles(userId: string, courseId: string): Promise<{ titles: string[]; totalCount: number }> {
  const where = { userId, courseId, status: "indexed" } as const
  const [rows, totalCount] = await Promise.all([
    prisma.document.findMany({ where, select: { title: true }, orderBy: { createdAt: "asc" }, take: DOCUMENT_TITLES_LIMIT }),
    prisma.document.count({ where }),
  ])
  return { titles: rows.map((r) => r.title), totalCount }
}

const WEAK_TOPIC_MARKER = /<!--\s*weak-topic:\s*([^-][\s\S]*?)\s*-->/

/** Pulls the tutor's hidden `<!-- weak-topic: ... -->` marker (if any) out of
 * a finished answer, returning the extracted topic and the answer with the
 * marker removed — mirrors stripBoardBlocks in components/tutor-board.tsx,
 * which does the same removal client-side so the raw marker is never shown.
 */
function parseWeakTopicSignal(answer: string): { topic: string | null; cleaned: string } {
  const match = answer.match(WEAK_TOPIC_MARKER)
  const cleaned = answer.replace(WEAK_TOPIC_MARKER, "").trim()
  const topic = match?.[1]?.trim() || null
  return { topic, cleaned }
}

/** Assemble retrieved context + history + weak topics + the new question into one prompt. */
export function buildPrompt(args: {
  chunks: RetrievedChunk[]
  history: ChatTurn[]
  weakTopics?: string[]
  documentTitles?: { titles: string[]; totalCount: number }
  truncatedReferencedTitles?: string[]
  query: string
}): string {
  const {
    chunks,
    history,
    weakTopics = [],
    documentTitles = { titles: [], totalCount: 0 },
    truncatedReferencedTitles = [],
    query,
  } = args

  // Prefix every chunk with its source metadata so the model can answer
  // file-specific questions and reason about chronological upload order.
  const contextBlock = chunks.length
    ? chunks
        .map((c, i) => {
          const fileName = c.fileName || "unknown"
          const uploadedAt = c.uploadTimestamp
            ? new Date(c.uploadTimestamp).toISOString()
            : "unknown"
          return `[${i + 1}] [Source File: ${fileName}, Uploaded At: ${uploadedAt}]\nText: ${c.text}`
        })
        .join("\n\n")
    : "(לא נמצאו קטעים רלוונטיים)"

  // Deliberately separate from contextBlock above: that's only the handful
  // of chunks most relevant to THIS question (topK), never the full set of
  // uploaded files. This list is the complete, authoritative inventory —
  // use it (not the excerpts above) whenever the student asks what
  // materials/documents exist for the course.
  const documentListBlock = documentTitles.titles.length
    ? [
        "",
        `רשימת כל חומרי הקורס שהועלו (${documentTitles.totalCount} קבצים, זו הרשימה המלאה והמדויקת — לא רק מה שמופיע בקטעים הרלוונטיים למעלה):`,
        documentTitles.titles.map((t) => `- ${t}`).join("\n"),
        documentTitles.totalCount > documentTitles.titles.length
          ? `(הרשימה הזו קוצרה ל-${documentTitles.titles.length} הראשונים מתוך ${documentTitles.totalCount} בסך הכול — ציין זאת במפורש אם הסטודנט שואל על המלאי המלא.)`
          : "",
      ].join("\n")
    : ""

  const historyBlock = history.length
    ? history.map((m) => `${m.role === "assistant" ? "עוזר" : "סטודנט"}: ${m.content}`).join("\n")
    : "(אין היסטוריית שיחה)"

  const weakTopicsBlock = weakTopics.length
    ? [
        "",
        `נושאים חלשים שהכי "בפיגור" לחזרה כרגע (עד ${WEAK_TOPICS_LIMIT}, לא בהכרח כל הנושאים שהסטודנט אי-פעם התקשה בהם — רק מה שעדיין רלוונטי לחזור עליו):`,
        weakTopics.map((t) => `- ${t}`).join("\n"),
        "אם רלוונטי לשאלה הנוכחית, התייחס אליהם ביוזמתך (למשל בהערה קצרה או בדוגמה נוספת) — אך אל תסטה מנושא השאלה. ואם הסטודנט שואל במפורש 'באילו נושאים אי-פעם התקשיתי' — ציין שזו רשימת מה שעדיין דורש חיזוק עכשיו, לא ארכיון מלא.",
      ].join("\n")
    : ""

  const truncatedReferencedBlock = truncatedReferencedTitles.length
    ? `\n(שים לב: הקובץ/ים ${truncatedReferencedTitles.map((t) => `"${t}"`).join(", ")} ארוכים מדי להיכלל במלואם — הקטעים שלמעלה הם רק החלק הראשון. אם הסטודנט מבקש סיכום/רשימה מלאה, ציין שהצגת רק חלק מהקובץ.)`
    : ""

  return [
    "חומרי הלימוד הרלוונטיים (Context):",
    contextBlock,
    truncatedReferencedBlock,
    documentListBlock,
    "",
    "היסטוריית השיחה האחרונה:",
    historyBlock,
    weakTopicsBlock,
    "",
    "שאלת הסטודנט הנוכחית:",
    query,
  ].join("\n")
}

export type ChatParams = {
  userId: string
  userName: string
  courseId: string
  sessionId: string
  message: string
  images?: ImageInput[]
  topK?: number
  historyLimit?: number
  /** Explicit model-picker choice from the UI — bypasses chooseRoute()
   * entirely when set (see manualRoute() in lib/llm/route.ts). */
  manualProvider?: ManualProvider
  /** Aborts the in-flight model call when the client disconnects (see chatStream). */
  signal?: AbortSignal
}

export type ChatStreamEvent =
  | { type: "sources"; chunks: RetrievedChunk[]; route: Route; model: string }
  | { type: "delta"; text: string }
  | { type: "done" }

/**
 * Full RAG turn, streamed: retrieve + route + answer + verify + persist,
 * yielding the answer token-by-token. `sessionId` must reference a ChatSession
 * that belongs to (userId, courseId).
 *
 * The user's turn is persisted immediately (before the model call), so history
 * survives even if the stream fails mid-flight. The assistant's turn is
 * persisted from whatever text accumulated by the time the loop exits,
 * successful or not — a partial answer beats a silently dropped one.
 */
export async function* chatStream(params: ChatParams): AsyncGenerator<ChatStreamEvent> {
  assertEmbeddingEnv()
  assertLlmEnv()

  const { userId, userName, courseId, sessionId, message, images, topK, historyLimit, manualProvider, signal } = params

  const route = manualProvider ? manualRoute(manualProvider) : chooseRoute(message, { hasImage: !!images?.length })
  const limits = ROUTE_LIMITS[route]
  // Skipped on "quick" (see lib/llm/route.ts) — that route exists to stay
  // under Groq's free-tier tokens-per-minute cap for short definitional
  // questions, and course status is both token cost and context the model
  // doesn't need to answer e.g. "what's Ohm's law".
  const [retrieval, history, weakTopics, courseStatus, documentTitles] = await Promise.all([
    retrieveContext({ userId, courseId, query: message, topK: limits?.topK ?? topK }),
    getRecentHistory(sessionId, limits?.historyLimit ?? historyLimit),
    getWeakTopics(userId, courseId),
    route === "quick" ? Promise.resolve("") : getCourseStatusBlock(userId, courseId),
    getDocumentTitles(userId, courseId),
  ])
  const { chunks, truncatedReferencedTitles } = retrieval

  const persistedMessage = images?.length
    ? `${message}\n\n[${images.length === 1 ? "צורפה תמונה" : `צורפו ${images.length} תמונות`}]`
    : message
  await prisma.chatMessage.create({ data: { sessionId, role: "user", content: persistedMessage } })

  const target = ROUTE_TARGETS[route]
  yield { type: "sources", chunks, route, model: target.model }

  const system = buildTutorSystem(userName, {
    confused: isConfusionSignal(message),
    courseStatus: courseStatus || undefined,
  })
  const prompt = buildPrompt({ chunks, history, weakTopics, documentTitles, truncatedReferencedTitles, query: message })

  let answer = ""
  try {
    answer = yield* answerWithFallback({
      userId,
      courseId,
      route,
      target,
      system,
      prompt,
      images,
      signal,
    })

    // The marker was already streamed raw to the client (hidden there by
    // stripBoardBlocks, the same way $$/```mermaid``` blocks are) — this
    // only affects what gets verified and persisted from here on, so a past
    // weak-topic tag never leaks into future prompt history as noise.
    const { topic: weakTopic, cleaned } = parseWeakTopicSignal(answer)
    answer = cleaned
    if (weakTopic) {
      // Awaited, not fire-and-forget: on serverless this function's process
      // can be frozen right after the response goes out (see the same note
      // on lib/auth.ts's logActivity call), which would silently drop an
      // un-awaited write. Both are individually non-fatal — a bookkeeping
      // failure here must never surface as a chat error to the student.
      try {
        await prisma.chatWeakSignal.create({ data: { userId, courseId, topic: weakTopic } })
      } catch (error) {
        console.error("[non-fatal] failed to record chat weak-topic signal:", error)
      }
      await recordWeakTopic(userId, courseId, weakTopic)
    }

    if ((route === "hard" || route === "hard-light" || route === "visual") && answer && !signal?.aborted) {
      const reviewer: ModelTarget =
        route === "hard" || route === "hard-light"
          ? { provider: "gemini", model: GEMINI_VERIFIER_MODEL }
          : { provider: "anthropic", model: CHAT_MODEL }
      const started = Date.now()
      let verdict: Verdict | null = null
      try {
        const review = await verifyAnswer({
          target: reviewer,
          question: message,
          answer,
          context: chunks.map((c) => c.text).join("\n\n"),
          images: route === "visual" ? images : undefined,
          signal,
        })
        verdict = review.verdict
        await logModelUsage({
          userId,
          courseId,
          provider: reviewer.provider,
          model: reviewer.model,
          route: "verify",
          feature: "verify",
          usage: review.usage,
          latencyMs: Date.now() - started,
          ok: verdict !== null,
        })
      } catch (error) {
        console.error("[non-fatal] verifier failed; answer delivered unreviewed:", error)
        await logModelUsage({
          userId,
          courseId,
          provider: reviewer.provider,
          model: reviewer.model,
          route: "verify",
          feature: "verify",
          usage: null,
          latencyMs: Date.now() - started,
          ok: false,
        })
      }
      if (verdict && !verdict.ok) {
        const note = `\n\n---\n**נקודה לבדיקה נוספת:** ${verdict.issues}`
        answer += note
        yield { type: "delta", text: note }
      }
    }
  } finally {
    // Persist whatever accumulated even on abort (signal fired) or error — a
    // partial answer beats a silently dropped one.
    if (answer) {
      await prisma.chatMessage.create({ data: { sessionId, role: "assistant", content: answer } })
    }
  }

  yield { type: "done" }
}

/**
 * Streams the routed model's answer. If a provider fails before producing any
 * text (missing key, rate limit, outage, or no first token in time), the turn
 * moves to the next model in the chain: route fallbacks, then the standard
 * Claude path. Every attempt is logged; the original model is kept in
 * `fallbackFrom`. A failure after text has reached the student is not retried.
 */
async function* answerWithFallback(args: {
  userId: string
  courseId: string
  route: Route
  target: ModelTarget
  system: ReturnType<typeof buildTutorSystem>
  prompt: string
  images?: ImageInput[]
  signal?: AbortSignal
}): AsyncGenerator<ChatStreamEvent, string> {
  const { userId, courseId, route, system, prompt, images, signal } = args
  const chain = [args.target, ...ROUTE_FALLBACKS[route], ROUTE_TARGETS.standard].filter(
    (target, index, all) => all.findIndex((t) => t.model === target.model) === index
  )
  const primaryModel = args.target.model
  let text = ""

  for (const target of chain) {
    const fallbackFrom = target.model === primaryModel ? undefined : primaryModel
    const started = Date.now()
    let usage: TokenUsage | null = null
    const attempt = new AbortController()
    const onCallerAbort = () => attempt.abort()
    signal?.addEventListener("abort", onCallerAbort)
    const firstTokenTimeout = FIRST_TOKEN_TIMEOUT_MS[route]
    let timer: ReturnType<typeof setTimeout> | undefined
    const armTimer = () => {
      if (firstTokenTimeout !== undefined) {
        timer = setTimeout(() => attempt.abort(new Error("no first token in time")), firstTokenTimeout)
      }
    }
    armTimer()

    try {
      const verifiedMath = (route === "hard" || route === "hard-light") && target.provider === "anthropic"
      for await (const part of streamModel({
        target,
        system,
        userPrompt: prompt,
        images: target.provider === "groq" ? undefined : images,
        verifiedMath,
        maxOutputTokens: ROUTE_LIMITS[route]?.maxOutputTokens ?? (verifiedMath ? MAX_OUTPUT_TOKENS_HARD : MAX_OUTPUT_TOKENS_STANDARD),
        signal: attempt.signal,
      })) {
        if (part.type === "delta") {
          if (timer) clearTimeout(timer)
          text += part.text
          yield { type: "delta", text: part.text }
        } else {
          usage = part.usage
        }
      }
      await logModelUsage({
        userId,
        courseId,
        provider: target.provider,
        model: target.model,
        route,
        feature: "chat",
        usage,
        latencyMs: Date.now() - started,
        ok: true,
        fallbackFrom,
      })
      return text
    } catch (error) {
      await logModelUsage({
        userId,
        courseId,
        provider: target.provider,
        model: target.model,
        route,
        feature: "chat",
        usage,
        latencyMs: Date.now() - started,
        ok: false,
        fallbackFrom,
      })
      if (signal?.aborted || text.length > 0 || target === chain[chain.length - 1]) throw error
      console.error(`[routing] ${target.model} failed, trying next model:`, error instanceof Error ? error.message : error)
    } finally {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener("abort", onCallerAbort)
    }
  }
  return text
}
