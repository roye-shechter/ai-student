import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { chatStream } from "@/lib/rag/chat"
import { assertEmbeddingEnv, assertLlmEnv } from "@/lib/rag/clients"
import type { ImageInput } from "@/lib/llm/stream"
import { MAX_IMAGES_PER_MESSAGE } from "@/lib/upload-types"
import { assertUnderDailyLimit, RateLimitExceededError } from "@/lib/rate-limit"
import { recordActivity } from "@/lib/learning-session"

/**
 * Chat endpoint — drives the enterprise RAG pipeline (lib/rag/chat.ts):
 * embed the question (OpenAI) → retrieve from Postgres/pgvector (scoped to
 * the authenticated user + course) → stream the answer from Anthropic
 * Claude → persist the turn in Postgres.
 *
 * The browser only sends the message and which course it is asking about.
 * `userId` is taken from the authenticated session (never trusted from the
 * client), and a ChatSession is resolved/created server-side so the pipeline
 * has the `sessionId` it needs for conversational memory.
 *
 * The response body is newline-delimited JSON (NDJSON), one line per event:
 *   {"type":"sources","chunks":[...],"sessionId":"..."}
 *   {"type":"delta","text":"..."}         (repeated per token)
 *   {"type":"done"}
 *   {"type":"error","message":"..."}      (only if something fails mid-stream)
 * Plain JSON error responses are used for anything that fails BEFORE the
 * stream starts (auth, validation, rate limit) — those can still use normal
 * HTTP status codes since no bytes have been sent yet.
 */

// pg-backed Prisma isn't edge-compatible, and the Anthropic stream needs the
// Node.js runtime's longer execution model.
export const runtime = "nodejs"

type ChatRequestBody = {
  message?: unknown
  courseCode?: unknown
  courseId?: unknown
  sessionId?: unknown
  images?: unknown
  manualProvider?: unknown
}

const MANUAL_PROVIDERS = ["claude", "gemini", "openai", "groq"] as const
type ManualProviderBody = (typeof MANUAL_PROVIDERS)[number]

function parseManualProvider(raw: unknown): ManualProviderBody | undefined {
  return typeof raw === "string" && (MANUAL_PROVIDERS as readonly string[]).includes(raw)
    ? (raw as ManualProviderBody)
    : undefined
}

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const
// Client-side compression keeps uploads around 1 MB; this is the hard ceiling (per image).
const MAX_IMAGE_BYTES = 3 * 1024 * 1024

/** Validates a whole message's worth of attached images at once — an empty/absent
 * array is fine (no attachment), but anything malformed, oversized, or over the
 * per-message cap fails the whole request rather than silently dropping images. */
function parseImages(raw: unknown): ImageInput[] | "invalid" {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > MAX_IMAGES_PER_MESSAGE) return "invalid"
  const images: ImageInput[] = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return "invalid"
    const { mimeType, base64 } = item as { mimeType?: unknown; base64?: unknown }
    if (typeof mimeType !== "string" || !(ALLOWED_IMAGE_TYPES as readonly string[]).includes(mimeType)) return "invalid"
    if (typeof base64 !== "string" || base64.length === 0) return "invalid"
    if (Math.floor((base64.length * 3) / 4) > MAX_IMAGE_BYTES) return "invalid"
    images.push({ mimeType: mimeType as (typeof ALLOWED_IMAGE_TYPES)[number], base64 })
  }
  return images
}

function ndjson(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj) + "\n")
}

export async function POST(req: Request) {
  // Everything runs inside one comprehensive try/catch so that ANY failure
  // (missing env keys, DB errors, OpenAI/Anthropic timeouts, etc.) is
  // logged and returned as JSON — never Next's default HTML error page, which
  // would break the client's response.json().
  try {
    // 1. Authenticate — the user id is the hard tenancy key for retrieval.
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    // The tutor persona greets the student by name. Prefer the full name, fall
    // back to the username, then to a neutral Hebrew default.
    const userName = session?.user?.fullName || session?.user?.username || "סטודנט"

    // 1b. Bound cost exposure — a coarse daily cap per user before any paid
    // API call is made. See lib/rate-limit.ts.
    try {
      await assertUnderDailyLimit(userId, "chat")
    } catch (error) {
      if (error instanceof RateLimitExceededError) {
        return NextResponse.json(
          { error: "הגעת למכסת ההודעות היומית שלך. נסה שוב מחר." },
          { status: 429 }
        )
      }
      throw error
    }

    // 2. Validate required keys up front (throws a precise, catchable error).
    assertEmbeddingEnv()
    assertLlmEnv()

    // 3. Parse and validate the request.
    let body: ChatRequestBody
    try {
      body = await req.json()
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
    }

    const message = typeof body.message === "string" ? body.message.trim() : ""
    if (!message) {
      return NextResponse.json({ error: "message is required" }, { status: 400 })
    }

    const images = parseImages(body.images)
    if (images === "invalid") {
      return NextResponse.json(
        { error: `תמונה לא נתמכת, גדולה מדי, או יותר מ-${MAX_IMAGES_PER_MESSAGE} תמונות בהודעה אחת` },
        { status: 400 }
      )
    }

    const manualProvider = parseManualProvider(body.manualProvider)

    // 4. Resolve the course. The UI identifies a course by its human courseCode
    //    (e.g. "matap1"); a raw courseId is also accepted.
    const courseId = typeof body.courseId === "string" ? body.courseId : undefined
    const courseCode = typeof body.courseCode === "string" ? body.courseCode : undefined

    const course = courseId
      ? await prisma.course.findUnique({ where: { id: courseId } })
      : courseCode
        ? await prisma.course.findUnique({ where: { courseCode } })
        : null

    if (!course) {
      return NextResponse.json(
        { error: "Unknown course (provide a valid courseCode or courseId)" },
        { status: 400 }
      )
    }

    // 5. Resolve the conversation thread. Reuse the supplied session if it
    //    belongs to this user+course, otherwise reuse the latest thread or
    //    open a new one.
    const requestedSessionId =
      typeof body.sessionId === "string" ? body.sessionId : undefined

    let chatSession = requestedSessionId
      ? await prisma.chatSession.findFirst({
          where: { id: requestedSessionId, userId, courseId: course.id },
        })
      : await prisma.chatSession.findFirst({
          where: { userId, courseId: course.id },
          orderBy: { updatedAt: "desc" },
        })

    if (!chatSession) {
      chatSession = await prisma.chatSession.create({
        data: { userId, courseId: course.id },
      })
    }

    // 5b. Track real study time for the dashboard's weekly-hours chart.
    // Never let a tracking hiccup break the actual chat turn.
    recordActivity(userId, course.id, "chat").catch((error) => {
      console.error("[non-fatal] recordActivity failed:", error)
    })

    // 6. Run the full RAG turn as a stream, forwarding each event to the
    // client as an NDJSON line. Once this ReadableStream starts, headers are
    // already committed — any failure from here on must be encoded as an
    // {"type":"error"} line, never a thrown error (the client would just see
    // a truncated response).
    const sessionId = chatSession.id

    // Propagates a client disconnect (the "stop" button, or the browser tab
    // closing) down to the Anthropic call itself — without this, an aborted
    // fetch on the client still burns tokens on the server until the model
    // finishes its full response (confirmed via manual testing: the request
    // kept running ~19s after the client had already disconnected).
    const abortController = new AbortController()
    let closed = false
    const responseBody = new ReadableStream<Uint8Array>({
      async start(controller) {
        const safeEnqueue = (obj: unknown) => {
          if (closed) return
          controller.enqueue(ndjson(obj))
        }
        try {
          for await (const event of chatStream({
            userId,
            userName,
            courseId: course.id,
            sessionId,
            message,
            images: images.length ? images : undefined,
            manualProvider,
            signal: abortController.signal,
          })) {
            if (closed) break
            if (event.type === "sources") {
              safeEnqueue({ type: "sources", chunks: event.chunks, sessionId, route: event.route, model: event.model })
            } else if (event.type === "delta") {
              safeEnqueue({ type: "delta", text: event.text })
            } else {
              safeEnqueue({ type: "done" })
            }
          }
        } catch (error) {
          // A client-initiated abort surfaces here as an APIUserAbortError —
          // that's expected, not a failure, so it gets no error line.
          if (!abortController.signal.aborted) {
            console.error("[CRITICAL_ERROR] /api/chat stream failed:", error)
            safeEnqueue({ type: "error", message: "אירעה שגיאה בתשובת המורה. נסה שוב." })
          }
        } finally {
          if (!closed) {
            closed = true
            controller.close()
          }
        }
      },
      cancel() {
        closed = true
        abortController.abort()
      },
    })

    // Pin the charset explicitly. The body bytes are already UTF-8, but some
    // clients/proxies fall back to latin-1 when no charset is declared, which
    // turns Hebrew (and math symbols) into gibberish on the wire.
    return new Response(responseBody, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
    })
  } catch (error) {
    console.error("[CRITICAL_ERROR] Route /api/chat failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בשרת ה-AI. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
