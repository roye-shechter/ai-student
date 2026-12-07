import { NextResponse, after } from "next/server"
import { getServerSession } from "next-auth"
import { del, get } from "@vercel/blob"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { ingestDocument } from "@/lib/rag/ingest"
import { assertEmbeddingEnv } from "@/lib/rag/clients"
import { transcribeAudio } from "@/lib/rag/transcribe"
import { assertUnderDailyLimit, RateLimitExceededError } from "@/lib/rate-limit"
import { isPdf, isTxt, isDocx, isPptx, isAudio, isImage, extractViaOcr } from "@/lib/rag/extract-text"
import { extractDocxText, extractPptxText } from "@/lib/rag/extract-office"
import { MAX_DOC_BYTES, MAX_AUDIO_BYTES, UNSUPPORTED_FILE_MESSAGE } from "@/lib/upload-types"
import { logActivity } from "@/lib/activity-log"
import { sanitizeText } from "@/lib/rag/sanitize-text"

/**
 * Document ingestion — finalize step.
 *
 * The browser has already PUT the raw file straight to Vercel Blob (see
 * app/api/upload/token/route.ts); this route only ever receives a small JSON
 * body naming that blob. It downloads the file server-side, extracts text
 * (transcribing audio via lib/rag/transcribe.ts; every PDF and photo goes
 * through lib/rag/extract-text.ts's extractViaOcr() — see that file's
 * comment for why PDFs are OCR'd unconditionally rather than read via a
 * structural text-layer parser), records a Document row, and responds
 * immediately with status "pending" — the actual
 * chunk/embed/upsert work (lib/rag/ingest.ts) runs afterwards via after(),
 * so a large document's processing time is never blocking the client's
 * request nor gated by a short synchronous timeout. The blob is deleted once
 * ingestion settles (success or failure) since the raw file has no further
 * purpose once its text has been extracted.
 */

export const runtime = "nodejs"
// Vercel Hobby's ceiling (Pro allows up to 300s — bump this if/when the
// project is confirmed to be on Pro) — headroom for the background
// embed/upsert work that now runs via after() below.
export const maxDuration = 60


export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    try {
      await assertUnderDailyLimit(userId, "upload")
    } catch (error) {
      if (error instanceof RateLimitExceededError) {
        return NextResponse.json(
          { error: "הגעת למכסת ההעלאות היומית שלך. נסה שוב מחר." },
          { status: 429 }
        )
      }
      throw error
    }

    assertEmbeddingEnv()

    const payload = (await req.json().catch(() => null)) as
      | { blobUrl?: string; fileName?: string; title?: string; courseCode?: string; courseId?: string }
      | null
    const blobUrl = payload?.blobUrl
    // fileName is the raw OS filename — used only for extension-based type
    // detection below (isPdf/isTxt/isAudio). `title` is the user-chosen
    // display name (required — see components/name-document-dialog.tsx)
    // and is what actually gets stored/cited; see the Document.create and
    // ingestDocument() calls further down.
    const fileName = payload?.fileName
    const title = typeof payload?.title === "string" ? payload.title.trim() : ""
    if (!blobUrl || !fileName) {
      return NextResponse.json({ error: "Missing blobUrl or fileName" }, { status: 400 })
    }
    if (!title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 })
    }

    const course = payload?.courseId
      ? await prisma.course.findUnique({ where: { id: payload.courseId } })
      : payload?.courseCode
        ? await prisma.course.findUnique({ where: { courseCode: payload.courseCode } })
        : null

    if (!course) {
      return NextResponse.json(
        { error: "Unknown course (provide a valid courseCode or courseId)" },
        { status: 400 }
      )
    }

    // Download the file from Blob storage — this is the real size/type
    // boundary now (the client's own checks are only a UX guardrail). The
    // blob is private, so this goes through the SDK (authenticates with
    // BLOB_READ_WRITE_TOKEN) rather than a plain fetch(blobUrl).
    let blobResult: Awaited<ReturnType<typeof get>>
    try {
      blobResult = await get(blobUrl, { access: "private" })
      if (!blobResult) throw new Error("Blob not found")
    } catch {
      return NextResponse.json({ error: "Failed to read the uploaded file" }, { status: 502 })
    }

    const contentType = blobResult.blob.contentType ?? ""
    const audio = isAudio(fileName, contentType)
    const pdf = isPdf(fileName, contentType)
    const txt = isTxt(fileName, contentType)
    const image = isImage(fileName, contentType)
    const docx = isDocx(fileName, contentType)
    const pptx = isPptx(fileName, contentType)
    if (!pdf && !txt && !audio && !image && !docx && !pptx) {
      await del(blobUrl).catch(() => {})
      return NextResponse.json(
        { error: UNSUPPORTED_FILE_MESSAGE },
        { status: 415 }
      )
    }

    const bytes = new Uint8Array(await new Response(blobResult.stream).arrayBuffer())
    if (bytes.byteLength === 0) {
      await del(blobUrl).catch(() => {})
      return NextResponse.json({ error: "File is empty" }, { status: 400 })
    }
    if (audio && bytes.byteLength > MAX_AUDIO_BYTES) {
      await del(blobUrl).catch(() => {})
      return NextResponse.json({ error: `קובץ ההקלטה גדול מדי (מקסימום ${MAX_AUDIO_BYTES / 1024 / 1024}MB)` }, { status: 413 })
    }
    if (!audio && bytes.byteLength > MAX_DOC_BYTES) {
      await del(blobUrl).catch(() => {})
      return NextResponse.json({ error: `הקובץ גדול מדי (מקסימום ${MAX_DOC_BYTES / 1024 / 1024}MB)` }, { status: 413 })
    }

    let text: string
    try {
      if (audio) {
        text = await transcribeAudio(new File([bytes], fileName, { type: contentType }))
      } else if (docx) {
        text = await extractDocxText(bytes)
      } else if (pptx) {
        text = await extractPptxText(bytes)
      } else if (image) {
        // No text layer to try first — a photo is OCR'd straight away.
        text = await extractViaOcr(bytes, contentType || "image/jpeg")
      } else if (pdf) {
        // OCR unconditionally — see lib/rag/extract-text.ts's file-level
        // comment for why a text-layer PDF parser isn't trustworthy here
        // (it silently corrupted Hebrew + embedded numbers in real course
        // material, which is worse than the cost/latency of always OCR'ing).
        text = await extractViaOcr(bytes, "application/pdf")
      } else {
        text = new TextDecoder("utf-8").decode(bytes)
      }
    } catch (error) {
      console.error(audio ? "Audio transcription failed:" : "Text extraction failed:", error)
      await del(blobUrl).catch(() => {})
      return NextResponse.json(
        { error: audio ? "תמלול ההקלטה נכשל" : "קריאת המסמך נכשלה" },
        { status: 422 }
      )
    }

    // Strip NUL bytes etc. — Postgres rejects them and ingestion would fail
    // in the background after the client was already told "uploaded".
    text = sanitizeText(text)

    if (!text.trim()) {
      await del(blobUrl).catch(() => {})
      return NextResponse.json(
        { error: audio ? "לא זוהה דיבור בהקלטה" : "לא זוהה טקסט קריא במסמך" },
        { status: 422 }
      )
    }

    const fileType = audio ? "audio" : pdf ? "pdf" : docx ? "docx" : pptx ? "pptx" : image ? "image" : "txt"
    const document = await prisma.document.create({
      data: {
        userId,
        courseId: course.id,
        title,
        fileType,
        fileSizeBytes: BigInt(bytes.byteLength),
      },
    })

    await logActivity({
      userId,
      type: "document_uploaded",
      metadata: { documentId: document.id, title, fileType, courseId: course.id },
    })

    // Respond immediately — the client polls /api/documents for status.
    // Chunk/embed/upsert happens after the response is sent, still within
    // this invocation (up to maxDuration), so it's never blocked by the
    // client's connection nor competing with the body-size boundary above.
    after(async () => {
      try {
        await ingestDocument({
          userId,
          courseId: course.id,
          documentId: document.id,
          // The user-chosen title, not the raw OS filename — this is what
          // ends up on every DocumentChunk.fileName, i.e. what the AI cites
          // in chat (lib/rag/chat.ts buildPrompt()).
          fileName: title,
          uploadTimestamp: document.createdAt.getTime(),
          text,
        })
      } catch (error) {
        // ingestDocument already marks the Document "failed" internally.
        console.error("[CRITICAL_ERROR] Background ingestion failed:", error)
      } finally {
        await del(blobUrl).catch(() => {})
      }
    })

    return NextResponse.json({
      documentId: document.id,
      title,
      status: document.status,
    })
  } catch (error) {
    console.error("[CRITICAL_ERROR] Route /api/upload/finalize failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בהעלאת המסמך. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
