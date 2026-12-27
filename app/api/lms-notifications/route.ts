import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

/**
 * Every Moodle-synced announcement and calendar event across every course
 * the current user is enrolled in — one clear, dedicated screen for them
 * (app/dashboard/notifications/page.tsx), instead of only the small
 * per-course sidebar card (components/lms-updates-card.tsx). Scoped by
 * Enrollment, same reasoning as /api/exam-dates: both tables are course-level
 * facts shared by every enrolled student, not per-user data.
 */
export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const enrollments = await prisma.enrollment.findMany({
      where: { userId, isActive: true },
      select: {
        course: {
          select: {
            id: true,
            courseCode: true,
            courseName: true,
            courseAnnouncements: {
              select: { id: true, title: true, body: true, postedAt: true, sourceUrl: true, createdAt: true },
            },
            lmsCalendarEvents: {
              select: { id: true, title: true, eventType: true, eventDate: true, sourceUrl: true },
            },
          },
        },
      },
    })

    const announcements = enrollments
      .flatMap(({ course }) =>
        course.courseAnnouncements.map((a) => ({
          id: a.id,
          title: a.title,
          body: a.body,
          postedAt: a.postedAt ?? a.createdAt,
          sourceUrl: a.sourceUrl,
          course: { id: course.id, courseCode: course.courseCode, courseName: course.courseName },
        }))
      )
      .sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime())

    const calendarEvents = enrollments
      .flatMap(({ course }) =>
        course.lmsCalendarEvents.map((ev) => ({
          id: ev.id,
          title: ev.title,
          eventType: ev.eventType,
          eventDate: ev.eventDate,
          sourceUrl: ev.sourceUrl,
          course: { id: course.id, courseCode: course.courseCode, courseName: course.courseName },
        }))
      )
      .sort((a, b) => a.eventDate.getTime() - b.eventDate.getTime())

    return NextResponse.json({ announcements, calendarEvents })
  } catch (error) {
    console.error("[CRITICAL_ERROR] GET /api/lms-notifications failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בטעינת ההודעות מ-Moodle. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
