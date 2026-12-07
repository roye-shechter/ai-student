import { getGemini, GEMINI_VISUAL_MODEL, GEMINI_VISUAL_FALLBACK_MODEL } from "./clients"

/**
 * File-type detection and text extraction shared by the upload finalize route.
 *
 * PDFs are read exclusively via Gemini OCR (extractViaOcr below) — see the
 * removal note there. There is deliberately no structural/text-layer PDF
 * parser in this file anymore (pdf2json was removed 2026-12-07): a library
 * that reads raw per-glyph text-showing operators has no way to reconstruct
 * reading order on its own, and real course PDFs here are Hebrew (RTL) with
 * embedded LTR numbers — exactly the case that breaks without a proper
 * bidi-aware layout reconstruction. A student reported the tutor citing
 * wrong numbers (a concentration read as "0.2 2 M" from source text that
 * should read "2.20 M"); tracing it to document_chunks showed every Hebrew
 * word letter-reversed and numbers shredded into disconnected digit
 * fragments — pdf2json was emitting `Texts[]` in raw content-stream order
 * with zero use of the x/y coordinates it actually provides, and this PDF's
 * generator apparently writes RTL runs pre-reversed for visual left-to-right
 * placement, which corrupts embedded numbers too once reassembled without
 * any bidi reconstruction. Correctly undoing that in general requires a full
 * Unicode Bidi Algorithm (UAX #9) implementation layered on positional line/
 * token reconstruction — real engineering effort with real ways to still get
 * it subtly wrong. OCR via a vision-capable model sidesteps the entire
 * problem class: reading a rendered page is reading order, by construction,
 * regardless of how the PDF's internal content stream encodes RTL/LTR runs.
 */

export {
  PDF_TYPES, TXT_TYPES, AUDIO_TYPES, AUDIO_EXTENSIONS, IMAGE_TYPES, IMAGE_EXTENSIONS,
  isPdf, isTxt, isDocx, isPptx, isAudio, isImage,
} from "@/lib/upload-types"

const OCR_PROMPT =
  "העתק את כל הטקסט הקריא מהמסמך/התמונה הזו, בדיוק כפי שהוא כתוב ולפי סדר הקריאה הטבעי " +
  "(עמוד אחר עמוד אם יש כמה עמודים). אל תסכם, אל תתרגם ואל תוסיף הערות, כותרות או תיאורים " +
  "משלך — רק את הטקסט הגולמי מתוך המסמך עצמו, ושום דבר נוסף."

/** Gemini returns transient 503/429 "high demand" errors on busy models; one retry recovers most (mirrors lib/llm/stream.ts's openGeminiStream). */
async function withGeminiRetry<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    const status = (error as { status?: number }).status
    const message = error instanceof Error ? error.message : String(error)
    const transient = status === 503 || status === 429 || /\b(503|429)\b/.test(message)
    if (!transient) throw error
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return call()
  }
}

async function ocrWithModel(model: string, bytes: Uint8Array, mimeType: string): Promise<string> {
  const gemini = getGemini()
  const stream = await withGeminiRetry(() =>
    gemini.models.generateContentStream({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType, data: Buffer.from(bytes).toString("base64") } },
            { text: OCR_PROMPT },
          ],
        },
      ],
    })
  )
  let text = ""
  for await (const chunk of stream) {
    if (chunk.text) text += chunk.text
  }
  return text
}

/**
 * The sole text-extraction path for every PDF (and for a direct photo of a
 * page, image/*) — see the file-level comment above for why there is no
 * structural PDF text parser anymore. Gemini already does the app's
 * multimodal reading (the chat's "visual" route, see lib/llm/route.ts —
 * "Gemini has the strongest multimodal reading here"), and it reads whole
 * multi-page PDFs natively, so this needs no PDF-to-image rendering step of
 * our own (which would've meant a new canvas dependency — pdf-parse pulled
 * in pdfjs-dist, which crashed trying to load the native @napi-rs/canvas
 * binary that doesn't exist in the Vercel image).
 *
 * Falls back to the same secondary model the chat's visual route uses
 * (GEMINI_VISUAL_FALLBACK_MODEL) if the primary model is still down after
 * withGeminiRetry's one retry — seen in practice: the primary model held a
 * sustained "high demand" 503 for several minutes straight, not just a
 * one-off blip.
 */
export async function extractViaOcr(bytes: Uint8Array, mimeType: string): Promise<string> {
  try {
    return await ocrWithModel(GEMINI_VISUAL_MODEL, bytes, mimeType)
  } catch (error) {
    console.error(`[ocr] ${GEMINI_VISUAL_MODEL} failed, trying fallback model:`, error instanceof Error ? error.message : error)
    return await ocrWithModel(GEMINI_VISUAL_FALLBACK_MODEL, bytes, mimeType)
  }
}
