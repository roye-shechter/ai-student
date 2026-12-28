import { NextResponse } from "next/server"
import { importExtensionMetadata } from "@/lib/lms/extension-metadata-import"
import { authenticateExtension, extensionErrorResponse, preflight, withCors } from "@/lib/lms/extension-auth"

/**
 * Announcements and calendar events scraped by the moodle-extension. Excluded
 * from proxy.ts's session gate; authenticated by the extension token.
 */

export const runtime = "nodejs"

export const OPTIONS = preflight

export async function POST(req: Request) {
  try {
    const user = await authenticateExtension(req)

    const payload = (await req.json().catch(() => null)) as
      | {
          targetCourseId?: string
          courseCode?: string
          courseName?: string
          announcements?: { title: string; body?: string; postedAt?: string; sourceUrl?: string }[]
          calendarEvents?: { title: string; eventDate: string; sourceUrl?: string; eventType?: "exam" | "assignment" | "other" }[]
        }
      | null

    const { targetCourseId, courseCode, courseName, announcements, calendarEvents } = payload ?? {}

    const result = await importExtensionMetadata({
      userId: user.id,
      targetCourseId,
      courseCode,
      courseName,
      announcements: Array.isArray(announcements) ? announcements.slice(0, 30) : [],
      calendarEvents: Array.isArray(calendarEvents) ? calendarEvents.slice(0, 50) : [],
    })

    return withCors(NextResponse.json(result))
  } catch (error) {
    return extensionErrorResponse("extension-metadata", error)
  }
}
