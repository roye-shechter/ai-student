"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Megaphone, CalendarClock } from "lucide-react"
import { readJson } from "@/lib/http"

type Announcement = { id: string; title: string; body: string | null; postedAt: string | null; sourceUrl: string | null }
type CalendarEvent = { id: string; title: string; eventType: string; eventDate: string; sourceUrl: string | null }

const EVENT_TYPE_LABEL: Record<string, string> = { exam: "בחינה", assignment: "הגשה", other: "אירוע" }
const EVENT_TYPE_COLOR: Record<string, string> = {
  exam: "text-red-300 border-red-900/50 bg-red-950/30",
  assignment: "text-[#ffb066] border-[#2a2015] bg-[#2a2015]/60",
  other: "text-neutral-300 border-[#242b3a] bg-[#161b26]",
}

function formatHebrewDate(iso: string) {
  return new Date(iso).toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric" })
}

/**
 * Read-only display of what the moodle-extension/ PoC has synced for this
 * course (see app/api/courses/[courseId]/lms-updates). Renders nothing when
 * both lists are empty — a course nobody has synced from Moodle looks
 * exactly like it did before this card existed.
 */
export function LmsUpdatesCard({ courseId }: { courseId: string }) {
  const [announcements, setAnnouncements] = useState<Announcement[]>([])
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/courses/${courseId}/lms-updates`)
      .then((res) => readJson<{ announcements: Announcement[]; calendarEvents: CalendarEvent[] }>(res))
      .then((data) => {
        if (cancelled || !data) return
        setAnnouncements(data.announcements)
        setEvents(data.calendarEvents)
      })
      .finally(() => !cancelled && setLoaded(true))
    return () => {
      cancelled = true
    }
  }, [courseId])

  if (!loaded || (announcements.length === 0 && events.length === 0)) return null

  return (
    <div className="glass-panel border border-[#242b3a] rounded-sm p-6 space-y-5">
      {events.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-300 flex items-center gap-2">
            <CalendarClock size={16} className="text-[#ff7a3d]" />
            מועדים מ-Moodle
          </h3>
          <ul className="space-y-1.5">
            {events.map((e) => (
              <li key={e.id} className="flex items-center gap-2 text-sm">
                <span className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${EVENT_TYPE_COLOR[e.eventType] ?? EVENT_TYPE_COLOR.other}`}>
                  {EVENT_TYPE_LABEL[e.eventType] ?? "אירוע"}
                </span>
                <span className="text-neutral-200 truncate">{e.title}</span>
                <span className="text-neutral-500 shrink-0">{formatHebrewDate(e.eventDate)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {announcements.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-300 flex items-center gap-2">
            <Megaphone size={16} className="text-[#ff7a3d]" />
            הודעות מ-Moodle
          </h3>
          <ul className="space-y-2">
            {announcements.map((a) => (
              <li key={a.id} className="text-sm">
                {a.sourceUrl ? (
                  <a href={a.sourceUrl} target="_blank" rel="noreferrer" className="text-neutral-200 hover:text-[#ffb066] transition-colors">
                    {a.title}
                  </a>
                ) : (
                  <span className="text-neutral-200">{a.title}</span>
                )}
                {a.postedAt && <span className="text-neutral-500 text-xs mr-2">{formatHebrewDate(a.postedAt)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Link href="/dashboard/notifications" className="block text-xs text-neutral-500 hover:text-[#ffb066] transition-colors pt-1">
        ראה את כל ההודעות מכל הקורסים ←
      </Link>
    </div>
  )
}
