import { prisma } from "@/lib/prisma"

/**
 * Phase D.1/D.3 PoC — same ad-hoc username-matching "auth" and same
 * NOT-production-safe caveats as lib/lms/extension-import.ts (see that
 * file's comment). This one ingests metadata scraped from a Moodle course
 * page (announcements forum, course calendar) instead of a document file —
 * no RAG/embedding pipeline involved, just course_announcements and
 * lms_calendar_events rows (see prisma/schema.prisma for why these are kept
 * separate from the existing ExamDate model).
 */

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
  username: string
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
  const user = await prisma.user.findUnique({ where: { username: input.username } })
  if (!user) {
    throw new Error(`Unknown username "${input.username}" — this PoC only matches an existing ai-student user by username.`)
  }

  let course
  if (input.targetCourseId) {
    course = await prisma.course.findUnique({ where: { id: input.targetCourseId } })
    if (!course) throw new Error(`Unknown targetCourseId "${input.targetCourseId}"`)
  } else {
    if (!input.courseCode || !input.courseName) {
      throw new Error("Need either targetCourseId or both courseCode and courseName")
    }
    course = await prisma.course.upsert({
      where: { courseCode: input.courseCode },
      create: { courseCode: input.courseCode, courseName: input.courseName },
      update: {},
    })
  }

  await prisma.enrollment.upsert({
    where: { userId_courseId: { userId: user.id, courseId: course.id } },
    create: { userId: user.id, courseId: course.id, isActive: true },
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
        data: { body: a.body, sourceUrl: a.sourceUrl },
      })
    } else {
      await prisma.courseAnnouncement.create({
        data: { courseId: course.id, title: a.title, body: a.body, postedAt, sourceUrl: a.sourceUrl },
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
        sourceUrl: e.sourceUrl,
      },
      update: { sourceUrl: e.sourceUrl },
    })
    eventsSaved++
  }

  return { courseId: course.id, announcementsSaved, eventsSaved }
}
