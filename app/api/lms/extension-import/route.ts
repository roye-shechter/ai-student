import { NextResponse } from "next/server"
import { assertEmbeddingEnv } from "@/lib/rag/clients"
import { importExtensionFile } from "@/lib/lms/extension-import"

/**
 * Phase D.1/D.3 proof-of-concept endpoint — receives one file from the
 * moodle-extension/ browser extension (scripts/README in that folder) and
 * feeds it into the existing unchanged RAG pipeline via
 * lib/lms/extension-import.ts.
 *
 * DEV/LOCAL ONLY. No real auth (matches by plain `username`), CORS wide open
 * for the extension origin — neither is acceptable past this PoC. Phase D.2
 * needs a proper per-install credential binding the extension to a real
 * ai-student session, not a username in the request body.
 */

export const runtime = "nodejs"
export const maxDuration = 60

function withCors(res: NextResponse) {
  res.headers.set("Access-Control-Allow-Origin", "*")
  res.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS")
  res.headers.set("Access-Control-Allow-Headers", "Content-Type")
  return res
}

export async function OPTIONS() {
  return withCors(new NextResponse(null, { status: 204 }))
}

export async function POST(req: Request) {
  try {
    assertEmbeddingEnv()

    const payload = (await req.json().catch(() => null)) as
      | {
          username?: string
          targetCourseId?: string
          courseCode?: string
          courseName?: string
          fileName?: string
          mimeType?: string
          base64?: string
        }
      | null

    const { username, targetCourseId, courseCode, courseName, fileName, mimeType, base64 } = payload ?? {}
    if (!username || !fileName || !base64 || (!targetCourseId && (!courseCode || !courseName))) {
      return withCors(
        NextResponse.json(
          { error: "Missing username/fileName/base64, and either targetCourseId or courseCode+courseName" },
          { status: 400 }
        )
      )
    }

    const result = await importExtensionFile({
      username,
      targetCourseId,
      courseCode,
      courseName,
      fileName,
      mimeType: mimeType ?? "",
      base64,
    })

    return withCors(NextResponse.json(result))
  } catch (error) {
    console.error("[extension-import] failed:", error)
    const message = error instanceof Error ? error.message : "Unknown error"
    return withCors(NextResponse.json({ error: message }, { status: 500 }))
  }
}
