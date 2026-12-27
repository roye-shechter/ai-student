import { NextResponse } from "next/server"
import { importExtensionMetadata } from "@/lib/lms/extension-metadata-import"

/**
 * Phase D.1/D.3 PoC endpoint — same caveats as /api/lms/extension-import
 * (DEV/LOCAL ONLY, no real auth, excluded from proxy.ts's session gate —
 * see that route's comment and proxy.ts's matcher comment).
 */

export const runtime = "nodejs"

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
    const payload = (await req.json().catch(() => null)) as
      | {
          username?: string
          targetCourseId?: string
          courseCode?: string
          courseName?: string
          announcements?: { title: string; body?: string; postedAt?: string; sourceUrl?: string }[]
          calendarEvents?: { title: string; eventDate: string; sourceUrl?: string; eventType?: "exam" | "assignment" | "other" }[]
        }
      | null

    const { username, targetCourseId, courseCode, courseName, announcements, calendarEvents } = payload ?? {}
    if (!username || (!targetCourseId && (!courseCode || !courseName))) {
      return withCors(
        NextResponse.json(
          { error: "Missing username, and either targetCourseId or courseCode+courseName" },
          { status: 400 }
        )
      )
    }

    const result = await importExtensionMetadata({
      username,
      targetCourseId,
      courseCode,
      courseName,
      announcements: announcements ?? [],
      calendarEvents: calendarEvents ?? [],
    })

    return withCors(NextResponse.json(result))
  } catch (error) {
    console.error("[extension-metadata] failed:", error)
    const message = error instanceof Error ? error.message : "Unknown error"
    return withCors(NextResponse.json({ error: message }, { status: 500 }))
  }
}
