"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { useSession } from "next-auth/react"
import { Megaphone, CalendarClock, Loader2, ExternalLink } from "lucide-react"
import { readJson } from "@/lib/http"

type Announcement = {
  id: string
  title: string
  body: string | null
  postedAt: string
  sourceUrl: string | null
  course: { id: string; courseCode: string; courseName: string }
}
type CalendarEvent = {
  id: string
  title: string
  eventType: string
  eventDate: string
  sourceUrl: string | null
  course: { id: string; courseCode: string; courseName: string }
}

const EVENT_TYPE_LABEL: Record<string, string> = { exam: "מבחן", assignment: "הגשה", other: "אירוע" }
const EVENT_TYPE_COLOR: Record<string, string> = {
  exam: "text-red-300 border-red-900/50 bg-red-950/30",
  assignment: "text-[#ffb066] border-[#2a2015] bg-[#2a2015]/60",
  other: "text-neutral-300 border-[#242b3a] bg-[#161b26]",
}

function formatHebrewDate(iso: string) {
  return new Date(iso).toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric" })
}
function formatHebrewDateTime(iso: string) {
  return new Date(iso).toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })
}

/**
 * One dedicated, chronological screen for every Moodle-synced update across
 * every course the student is enrolled in — upcoming exam/assignment dates
 * first, then every announcement, newest first. The per-course sidebar card
 * (components/lms-updates-card.tsx) only ever shows one course at a time and
 * caps each list at a handful of rows; this is the "see everything, clearly"
 * screen for that same data.
 */
export default function NotificationsPage() {
  const { status } = useSession()
  const [announcements, setAnnouncements] = useState<Announcement[]>([])
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (status !== "authenticated") return
    fetch("/api/lms-notifications")
      .then((res) => readJson<{ announcements?: Announcement[]; calendarEvents?: CalendarEvent[]; error?: string }>(res))
      .then((data) => {
        if (!data) return setError("אירעה שגיאה בטעינת ההודעות.")
        setAnnouncements(data.announcements ?? [])
        setEvents(data.calendarEvents ?? [])
      })
      .finally(() => setLoading(false))
  }, [status])

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const upcomingEvents = events.filter((e) => new Date(e.eventDate) >= today)
  const pastEvents = events.filter((e) => new Date(e.eventDate) < today)

  return (
    <div className="relative z-10 min-h-screen text-[#f5f6f8] p-8" dir="rtl">
      <div className="max-w-3xl mx-auto space-y-8">
        <header className="border-b border-[#242b3a] pb-6 flex items-center justify-between">
          <div>
            <h1 className="font-serif text-4xl gold-text">הודעות מ-Moodle</h1>
            <p className="text-[#8b93a3] text-base mt-2">
              כל מועד והודעה שסונכרנו מ-Moodle, מכל הקורסים שלך — במקום אחד, לפי תאריך.
            </p>
          </div>
          <Link href="/dashboard" className="text-sm text-[#8b93a3] hover:text-[#ffb066] shrink-0">
            ← חזרה לדשבורד
          </Link>
        </header>

        {loading ? (
          <div className="flex items-center gap-2 text-[#8b93a3] py-8">
            <Loader2 className="animate-spin text-[#ff7a3d]" size={20} />
            טוען...
          </div>
        ) : error ? (
          <p className="text-red-400 text-sm">{error}</p>
        ) : announcements.length === 0 && events.length === 0 ? (
          <p className="text-sm text-[#8b93a3]">
            עדיין אין כאן כלום — סנכרן קודם קורס דרך{" "}
            <Link href="/dashboard/moodle-sync" className="text-[#ffb066] underline underline-offset-2">
              סנכרון Moodle
            </Link>
            .
          </p>
        ) : (
          <>
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-neutral-300 flex items-center gap-2">
                <CalendarClock size={16} className="text-[#ff7a3d]" />
                מועדים קרובים ({upcomingEvents.length})
              </h2>
              {upcomingEvents.length === 0 ? (
                <p className="text-sm text-[#8b93a3]">אין מועדים קרובים שסונכרנו.</p>
              ) : (
                <div className="glass-panel border border-[#242b3a] rounded-sm divide-y divide-[#242b3a]">
                  {upcomingEvents.map((e) => (
                    <Link
                      key={e.id}
                      href={`/dashboard/${e.course.courseCode}`}
                      className="flex items-center gap-3 p-4 hover:bg-[#161b26] transition-colors"
                    >
                      <span className={`text-[11px] px-2 py-1 rounded border shrink-0 ${EVENT_TYPE_COLOR[e.eventType] ?? EVENT_TYPE_COLOR.other}`}>
                        {EVENT_TYPE_LABEL[e.eventType] ?? "אירוע"}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm text-neutral-200 truncate">
                          {e.eventType === "other" ? e.title : `${EVENT_TYPE_LABEL[e.eventType]} — ${e.course.courseName}`}
                        </span>
                        <span className="block text-xs text-neutral-500">{e.course.courseName}</span>
                      </span>
                      <span className="text-xs text-neutral-400 shrink-0">{formatHebrewDateTime(e.eventDate)}</span>
                    </Link>
                  ))}
                </div>
              )}
              {pastEvents.length > 0 && (
                <p className="text-xs text-neutral-600">{pastEvents.length} מועדים נוספים כבר עברו.</p>
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-neutral-300 flex items-center gap-2">
                <Megaphone size={16} className="text-[#ff7a3d]" />
                הודעות ({announcements.length})
              </h2>
              {announcements.length === 0 ? (
                <p className="text-sm text-[#8b93a3]">אין הודעות שסונכרנו.</p>
              ) : (
                <div className="glass-panel border border-[#242b3a] rounded-sm divide-y divide-[#242b3a]">
                  {announcements.map((a) => (
                    <div key={a.id} className="flex items-start gap-3 p-4">
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm text-neutral-200">{a.title}</span>
                        <span className="block text-xs text-neutral-500 mt-0.5">
                          {a.course.courseName} · {formatHebrewDate(a.postedAt)}
                        </span>
                      </span>
                      {a.sourceUrl && (
                        <a
                          href={a.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 text-neutral-500 hover:text-[#ffb066] transition-colors"
                          title="פתח ב-Moodle"
                        >
                          <ExternalLink size={14} />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
