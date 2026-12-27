"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { CalendarDays, ChevronRight, ChevronLeft, Loader2 } from "lucide-react"
import { EXAM_DATE_LABELS, isExamDateType, formatDateOnlyHebrew } from "@/lib/exam-dates"
import { readJson } from "@/lib/http"

type ExamDateApiEntry = {
  id: string
  type: string
  date: string
  course: { id: string; courseCode: string; courseName: string }
}

type LmsEventApiEntry = {
  id: string
  title: string
  eventType: string
  date: string
  sourceUrl: string | null
  course: { id: string; courseCode: string; courseName: string }
}

/** One shape for both an ExamDate row and an LmsCalendarEvent row, so the
 * grid and the agenda list each merge and sort them just once. "exam" (red)
 * and "assignment" (amber) get their own color and title wording per the
 * course name, as asked; "other" Moodle events (anything that isn't clearly
 * an exam or a due date) get a neutral third color instead of being folded
 * into one of the other two and misleading the student. */
type UnifiedEvent = {
  id: string
  kind: "exam" | "assignment" | "other"
  title: string
  date: Date
  isDateOnly: boolean
  course: { id: string; courseCode: string; courseName: string }
  sourceUrl?: string | null
}

const KIND_LABEL: Record<UnifiedEvent["kind"], string> = { exam: "מבחן", assignment: "הגשה", other: "אירוע" }
const KIND_DOT: Record<UnifiedEvent["kind"], string> = { exam: "bg-red-400", assignment: "bg-[#ff7a3d]", other: "bg-neutral-400" }
const KIND_TEXT: Record<UnifiedEvent["kind"], string> = { exam: "text-red-300", assignment: "text-[#ffb066]", other: "text-neutral-400" }

const HEBREW_MONTHS = [
  "ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני",
  "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר",
]
const HEBREW_WEEKDAYS = ["א", "ב", "ג", "ד", "ה", "ו", "ש"]

function dayKey(date: Date, isDateOnly: boolean) {
  return isDateOnly
    ? `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`
    : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

/**
 * Main-dashboard calendar: a display-only month grid marking every day that
 * has an exam date (set manually, per course) or a Moodle-synced calendar
 * event (lib/lms/extension-metadata-import.ts — assignment due dates, exams,
 * anything else Moodle's own calendar lists), across every course the user
 * is enrolled in (/api/exam-dates) — plus an agenda list of the closest
 * upcoming ones. One merged, sorted list and one color per kind, so "what's
 * due soon" never requires checking two separate places.
 */
export function DashboardExamCalendar() {
  const [events, setEvents] = useState<UnifiedEvent[]>([])
  const [loading, setLoading] = useState(true)
  const now = new Date()
  const [viewYear, setViewYear] = useState(now.getFullYear())
  const [viewMonth, setViewMonth] = useState(now.getMonth())

  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch("/api/exam-dates")
        const data = await readJson<{ examDates?: ExamDateApiEntry[]; lmsEvents?: LmsEventApiEntry[] }>(res)
        if (!res.ok || !data) return

        const fromExamDates: UnifiedEvent[] = (data.examDates ?? []).map((ed) => ({
          id: `exam:${ed.id}`,
          kind: "exam",
          title: EXAM_DATE_LABELS[isExamDateType(ed.type) ? ed.type : "final_a"],
          date: new Date(ed.date),
          isDateOnly: true,
          course: ed.course,
        }))

        const fromLmsEvents: UnifiedEvent[] = (data.lmsEvents ?? []).map((ev) => ({
          id: `lms:${ev.id}`,
          kind: ev.eventType === "exam" || ev.eventType === "assignment" ? ev.eventType : "other",
          title: ev.eventType === "other" ? ev.title : KIND_LABEL[ev.eventType as "exam" | "assignment"],
          date: new Date(ev.date),
          isDateOnly: false,
          course: ev.course,
          sourceUrl: ev.sourceUrl,
        }))

        setEvents([...fromExamDates, ...fromLmsEvents].sort((a, b) => a.date.getTime() - b.date.getTime()))
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const byDay = useMemo(() => {
    const map = new Map<string, UnifiedEvent[]>()
    for (const event of events) {
      const key = dayKey(event.date, event.isDateOnly)
      map.set(key, [...(map.get(key) ?? []), event])
    }
    return map
  }, [events])

  const upcoming = useMemo(() => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    return events.filter((e) => e.date >= today).slice(0, 6)
  }, [events])

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const leadingBlanks = new Date(viewYear, viewMonth, 1).getDay()
  const cells: (number | null)[] = [
    ...Array(leadingBlanks).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ]
  while (cells.length % 7 !== 0) cells.push(null)

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11)
      setViewYear((y) => y - 1)
    } else setViewMonth((m) => m - 1)
  }
  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0)
      setViewYear((y) => y + 1)
    } else setViewMonth((m) => m + 1)
  }

  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[#8b93a3] py-8">
        <Loader2 className="animate-spin text-[#ff7a3d]" size={20} />
        טוען את מועדי הבחינות...
      </div>
    )
  }

  const hasEntries = events.length > 0

  return (
    <section className="dash-course-card grid grid-cols-1 md:grid-cols-[1fr_auto] gap-6 glass-panel border border-[#242b3a] rounded-sm p-6">
      <div>
        <div className="flex items-center justify-between mb-4">
          <button type="button" onClick={goPrevMonth} className="p-1.5 rounded-sm text-neutral-400 hover:text-[#ffb066] hover:bg-[#161b26] transition-colors" aria-label="החודש הקודם">
            <ChevronRight size={16} />
          </button>
          <span className="text-sm font-medium text-white">
            {HEBREW_MONTHS[viewMonth]} {viewYear}
          </span>
          <button type="button" onClick={goNextMonth} className="p-1.5 rounded-sm text-neutral-400 hover:text-[#ffb066] hover:bg-[#161b26] transition-colors" aria-label="החודש הבא">
            <ChevronLeft size={16} />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 mb-1">
          {HEBREW_WEEKDAYS.map((d) => (
            <span key={d} className="text-[11px] text-neutral-500 text-center py-1">{d}</span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {cells.map((day, i) => {
            if (day === null) return <span key={i} />
            const key = `${viewYear}-${viewMonth}-${day}`
            const dayEntries = byDay.get(key) ?? []
            const isToday = key === todayKey
            const kinds = [...new Set(dayEntries.map((e) => e.kind))]
            return (
              <div
                key={i}
                title={dayEntries.map((e) => `${KIND_LABEL[e.kind]} — ${e.course.courseName}${e.kind === "other" ? `: ${e.title}` : ""}`).join(", ")}
                className={`h-9 rounded-sm text-sm flex flex-col items-center justify-center gap-0.5 ${
                  isToday ? "border border-[#ff7a3d]/40 text-[#ffb066]" : "text-neutral-300"
                }`}
              >
                {day}
                {kinds.length > 0 && (
                  <span className="flex items-center gap-0.5">
                    {kinds.map((k) => (
                      <span key={k} className={`h-1 w-1 rounded-full ${KIND_DOT[k]}`} />
                    ))}
                  </span>
                )}
              </div>
            )
          })}
        </div>

        {hasEntries && (
          <div className="flex items-center gap-4 mt-3 text-[11px] text-neutral-500">
            <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-red-400" /> מבחן</span>
            <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#ff7a3d]" /> הגשה</span>
            <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-neutral-400" /> אירוע אחר</span>
          </div>
        )}
      </div>

      <div className="md:w-64 md:border-r md:border-[#242b3a] md:pr-6 space-y-3">
        <h3 className="text-sm font-medium text-[#ffb066] flex items-center gap-2">
          <CalendarDays size={16} />
          הקרוב אליך
        </h3>
        {!hasEntries ? (
          <p className="text-xs text-neutral-500">
            עדיין אין מועדים. הוסף מועדי בחינה דרך הכרטיס &quot;מועדי בחינות&quot; בעמוד הקורס, או סנכרן מ-Moodle דרך &quot;סנכרון Moodle&quot; למעלה.
          </p>
        ) : upcoming.length === 0 ? (
          <p className="text-xs text-neutral-500">כל המועדים שהוגדרו כבר עברו.</p>
        ) : (
          <ul className="space-y-2">
            {upcoming.map((e) => (
              <li key={e.id}>
                <Link
                  href={`/dashboard/${e.course.courseCode}`}
                  className="flex flex-col gap-0.5 text-xs group hover:text-[#ffb066] transition-colors"
                >
                  <span className={`${KIND_TEXT[e.kind]} group-hover:text-[#ffb066]`}>
                    {KIND_LABEL[e.kind]} — {e.course.courseName}
                    {e.kind === "other" && `: ${e.title}`}
                  </span>
                  <span className="text-white">
                    {e.isDateOnly
                      ? formatDateOnlyHebrew(e.date)
                      : e.date.toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
