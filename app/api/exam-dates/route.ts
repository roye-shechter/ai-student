import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

/**
 * Every exam date across every course the current user is enrolled in, PLUS
 * every Moodle-synced calendar event (lib/lms/extension-metadata-import.ts —
 * assignment due dates, exams, anything else Moodle's own calendar lists) —
 * together power the main dashboard's calendar (app/dashboard/page.tsx /
 * DashboardExamCalendar). Both come from the same Enrollment scope (not by
 * row ownership — ExamDate and LmsCalendarEvent are course-level, shared by
 * every enrolled student), so a student only sees dates for courses they've
 * actually joined. Kept as one response (not a second endpoint) so the
 * calendar always renders both kinds in sync, never one stale relative to
 * the other.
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
            examDates: { select: { id: true, type: true, date: true } },
            lmsCalendarEvents: { select: { id: true, title: true, eventType: true, eventDate: true, sourceUrl: true } },
          },
        },
      },
    })

    const examDates = enrollments
      .flatMap(({ course }) =>
        course.examDates.map((ed) => ({
          id: ed.id,
          type: ed.type,
          date: ed.date,
          course: { id: course.id, courseCode: course.courseCode, courseName: course.courseName },
        }))
      )
      .sort((a, b) => a.date.getTime() - b.date.getTime())

    const lmsEvents = enrollments
      .flatMap(({ course }) =>
        course.lmsCalendarEvents.map((ev) => ({
          id: ev.id,
          title: ev.title,
          eventType: ev.eventType,
          date: ev.eventDate,
          sourceUrl: ev.sourceUrl,
          course: { id: course.id, courseCode: course.courseCode, courseName: course.courseName },
        }))
      )
      .sort((a, b) => a.date.getTime() - b.date.getTime())

    return NextResponse.json({ examDates, lmsEvents })
  } catch (error) {
    console.error("[CRITICAL_ERROR] GET /api/exam-dates failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בטעינת מועדי הבחינות. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
