import { prisma } from "@/lib/prisma"
import { resolveSyncCourse } from "@/lib/lms/extension-auth"

/**
 * Ingests metadata scraped from a Moodle course page (announcements forum,
 * course calendar) — no RAG/embedding pipeline, just course_announcements and
 * lms_calendar_events rows (see prisma/schema.prisma for why these are kept
 * separate from ExamDate). Both tables are shared by everyone in the course.
 */

// sourceUrl is rendered as a link on other students' screens, so anything that
// isn't a plain web address (javascript:, data:) is dropped.
function webUrl(url: string | undefined): string | undefined {
  return typeof url === "string" && /^https?:\/\//i.test(url) ? url : undefined
}

export type ExtensionAnnouncementInput = {
  title: string
  body?: string
  postedAt?: string // ISO date string, or omitted if Moodle didn't show one
  sourceUrl?: string
}

export type ExtensionCalendarEventInput = {
  title: string
  eventDate: string // ISO date string
  sourceUrl?: string
  // A confident hint from the scraper (Moodle's own data-event-component,
  // e.g. mod_assign/mod_quiz — see moodle-extension/content.js) beats
  // guessing from the title text; omitted when the scraper isn't sure.
  eventType?: "exam" | "assignment" | "other"
}

export type ExtensionMetadataInput = {
  userId: string // from authenticateExtension(), never from the request body
  targetCourseId?: string
  courseCode?: string
  courseName?: string
  announcements: ExtensionAnnouncementInput[]
  calendarEvents: ExtensionCalendarEventInput[]
}

export type ExtensionMetadataResult = {
  courseId: string
  announcementsSaved: number
  eventsSaved: number
}

// Heuristic only (flagged as such on LmsCalendarEvent.eventType in the
// schema) — Moodle calendar events are free text with no structured "this
// is an exam" flag, so this is a best-effort classification for display,
// never used to decide anything load-bearing (grades, access, etc).
function classifyEventType(title: string): "exam" | "assignment" | "other" {
  const t = title.toLowerCase()
  if (/בוחן|מבחן|מועד א|מועד ב|מועד ג|\bexam\b|midterm|\bfinal\b/.test(t)) return "exam"
  if (/הגש|מטלה|תרגיל|assignment|homework|\bdue\b/.test(t)) return "assignment"
  return "other"
}

export async function importExtensionMetadata(input: ExtensionMetadataInput): Promise<ExtensionMetadataResult> {
  const course = await resolveSyncCourse(input.userId, input)

  await prisma.enrollment.upsert({
    where: { userId_courseId: { userId: input.userId, courseId: course.id } },
    create: { userId: input.userId, courseId: course.id, isActive: true },
    update: { isActive: true },
  })

  // Not a plain upsert: the (courseId, title, postedAt) unique constraint has
  // a nullable postedAt, and Prisma's compound-unique `where` input rejects
  // null there (SQL NULL isn't equality-comparable, so it can't be used to
  // look up a unique row) — find-then-create/update by hand instead.
  let announcementsSaved = 0
  for (const a of input.announcements) {
    const postedAt = a.postedAt ? new Date(a.postedAt) : null
    if (postedAt && Number.isNaN(postedAt.getTime())) continue
    const existing = await prisma.courseAnnouncement.findFirst({
      where: { courseId: course.id, title: a.title, postedAt },
    })
    if (existing) {
      await prisma.courseAnnouncement.update({
        where: { id: existing.id },
        data: { body: a.body, sourceUrl: webUrl(a.sourceUrl) },
      })
    } else {
      await prisma.courseAnnouncement.create({
        data: { courseId: course.id, title: a.title, body: a.body, postedAt, sourceUrl: webUrl(a.sourceUrl) },
      })
    }
    announcementsSaved++
  }

  let eventsSaved = 0
  for (const e of input.calendarEvents) {
    const eventDate = new Date(e.eventDate)
    if (Number.isNaN(eventDate.getTime())) continue
    await prisma.lmsCalendarEvent.upsert({
      where: { courseId_title_eventDate: { courseId: course.id, title: e.title, eventDate } },
      create: {
        courseId: course.id,
        title: e.title,
        eventDate,
        eventType: e.eventType ?? classifyEventType(e.title),
        sourceUrl: webUrl(e.sourceUrl),
      },
      update: { sourceUrl: webUrl(e.sourceUrl) },
    })
    eventsSaved++
  }

  return { courseId: course.id, announcementsSaved, eventsSaved }
}
