import { NextResponse } from "next/server"
import { assertEmbeddingEnv } from "@/lib/rag/clients"
import { assertUnderDailyLimit, RateLimitExceededError } from "@/lib/rate-limit"
import { importExtensionFile } from "@/lib/lms/extension-import"
import {
  authenticateExtension,
  ExtensionRequestError,
  extensionErrorResponse,
  preflight,
  withCors,
} from "@/lib/lms/extension-auth"

/**
 * Receives one file from the moodle-extension/ browser extension and feeds it
 * into the existing RAG pipeline. Excluded from proxy.ts's session gate;
 * authenticated by the extension token, and counted against the same daily
 * upload quota as a manual upload.
 */

export const runtime = "nodejs"
export const maxDuration = 60

export const OPTIONS = preflight

export async function POST(req: Request) {
  try {
    const user = await authenticateExtension(req)
    assertEmbeddingEnv()

    const payload = (await req.json().catch(() => null)) as
      | {
          targetCourseId?: string
          courseCode?: string
          courseName?: string
          fileName?: string
          mimeType?: string
          base64?: string
        }
      | null

    const { targetCourseId, courseCode, courseName, fileName, mimeType, base64 } = payload ?? {}
    if (!fileName || !base64) {
      throw new ExtensionRequestError("Missing fileName/base64", 400)
    }

    await assertUnderDailyLimit(user.id, "upload")

    const result = await importExtensionFile({
      userId: user.id,
      targetCourseId,
      courseCode,
      courseName,
      fileName,
      mimeType: mimeType ?? "",
      base64,
    })

    return withCors(NextResponse.json(result))
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      return withCors(NextResponse.json({ error: error.message }, { status: 429 }))
    }
    return extensionErrorResponse("extension-import", error)
  }
}
