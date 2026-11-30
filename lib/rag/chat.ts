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
  ROUTE_FALLBACKS,
  ROUTE_LIMITS,
  ROUTE_TARGETS,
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

/**
 * Retrieve the most relevant chunks for a query, rigidly scoped to the
 * tenant. `WHERE "userId" = ? AND "courseId" = ?` is the hard isolation
 * boundary (every DocumentChunk row carries both directly, see
 * prisma/schema.prisma) — an ANN search (pgvector HNSW index, cosine
 * distance) then ranks within that already-filtered set.
 */
export async function retrieveContext(args: {
  userId: string
  courseId: string
  query: string
  topK?: number
}): Promise<RetrievedChunk[]> {
  const { userId, courseId, query, topK = DEFAULT_TOP_K } = args
  const vector = await embedQuery(query)
  const vectorSql = toVectorSql(vector)

  const rows = await prisma.$queryRaw<ChunkRow[]>`
    SELECT "documentId", "chunkIndex", text, "fileName", "uploadedAt",
           1 - (embedding <=> ${vectorSql}::vector) AS score
    FROM document_chunks
    WHERE "userId" = ${userId} AND "courseId" = ${courseId}
    ORDER BY embedding <=> ${vectorSql}::vector
    LIMIT ${topK}
  `

  return rows.map((row) => ({
    text: row.text,
    score: row.score,
    documentId: row.documentId,
    chunkIndex: row.chunkIndex,
    fileName: row.fileName,
    uploadTimestamp: row.uploadedAt.getTime(),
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
  query: string
}): string {
  const { chunks, history, weakTopics = [], documentTitles = { titles: [], totalCount: 0 }, query } = args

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

  return [
    "חומרי הלימוד הרלוונטיים (Context):",
    contextBlock,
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
  image?: ImageInput
  topK?: number
  historyLimit?: number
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

  const { userId, userName, courseId, sessionId, message, image, topK, historyLimit, signal } = params

  const route = chooseRoute(message, { hasImage: !!image })
  const limits = ROUTE_LIMITS[route]
  // Skipped on "quick" (see lib/llm/route.ts) — that route exists to stay
  // under Groq's free-tier tokens-per-minute cap for short definitional
  // questions, and course status is both token cost and context the model
  // doesn't need to answer e.g. "what's Ohm's law".
  const [chunks, history, weakTopics, courseStatus, documentTitles] = await Promise.all([
    retrieveContext({ userId, courseId, query: message, topK: limits?.topK ?? topK }),
    getRecentHistory(sessionId, limits?.historyLimit ?? historyLimit),
    getWeakTopics(userId, courseId),
    route === "quick" ? Promise.resolve("") : getCourseStatusBlock(userId, courseId),
    getDocumentTitles(userId, courseId),
  ])

  const persistedMessage = image ? `${message}\n\n[צורפה תמונה]` : message
  await prisma.chatMessage.create({ data: { sessionId, role: "user", content: persistedMessage } })

  const target = ROUTE_TARGETS[route]
  yield { type: "sources", chunks, route, model: target.model }

  const system = buildTutorSystem(userName, {
    confused: isConfusionSignal(message),
    courseStatus: courseStatus || undefined,
  })
  const prompt = buildPrompt({ chunks, history, weakTopics, documentTitles, query: message })

  let answer = ""
  try {
    answer = yield* answerWithFallback({
      userId,
      courseId,
      route,
      target,
      system,
      prompt,
      image,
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
          image: route === "visual" ? image : undefined,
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
  image?: ImageInput
  signal?: AbortSignal
}): AsyncGenerator<ChatStreamEvent, string> {
  const { userId, courseId, route, system, prompt, image, signal } = args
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
        image: target.provider === "groq" ? undefined : image,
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
