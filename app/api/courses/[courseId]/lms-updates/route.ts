import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

/**
 * Read-only: course_announcements and lms_calendar_events populated by the
 * moodle-extension/ PoC (lib/lms/extension-metadata-import.ts). Course-level
 * facts like exam-dates (see app/api/courses/[courseId]/exam-dates), not
 * per-user — normal session auth here, unlike the extension's own write
 * endpoints under /api/lms/*, which proxy.ts deliberately excludes.
 */

export async function GET(_req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { courseId } = await ctx.params
    const [announcements, calendarEvents] = await Promise.all([
      prisma.courseAnnouncement.findMany({
        where: { courseId },
        orderBy: { postedAt: "desc" },
        select: { id: true, title: true, body: true, postedAt: true, sourceUrl: true },
        take: 20,
      }),
      prisma.lmsCalendarEvent.findMany({
        where: { courseId },
        orderBy: { eventDate: "asc" },
        select: { id: true, title: true, eventType: true, eventDate: true, sourceUrl: true },
        take: 30,
      }),
    ])

    return NextResponse.json({ announcements, calendarEvents })
  } catch (error) {
    console.error("[CRITICAL_ERROR] GET /api/courses/[courseId]/lms-updates failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בטעינת העדכונים מ-Moodle. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
