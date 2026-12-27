import Link from "next/link"
import { CheckCircle2 } from "lucide-react"
import type { CourseDocument } from "@/hooks/use-course-documents"

/**
 * The one visible sign, on the course page itself, that a sync via
 * moodle-extension/ (lib/lms/extension-import.ts) actually happened — before
 * this, a successful sync looked identical to nothing happening at all,
 * since the materials list doesn't say where each document came from.
 * Renders nothing for a course nobody has synced from Moodle.
 */
export function MoodleSyncStatus({ documents }: { documents: CourseDocument[] }) {
  const synced = documents.filter((d) => d.source === "moodle_extension")
  if (synced.length === 0) return null

  const lastSyncedAt = synced.reduce(
    (latest, d) => (d.createdAt > latest ? d.createdAt : latest),
    synced[0].createdAt
  )
  const formatted = new Date(lastSyncedAt).toLocaleDateString("he-IL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })

  return (
    <div className="flex items-center gap-2 text-[13px] text-emerald-400/90 bg-emerald-950/20 border border-emerald-900/40 rounded-sm px-3 py-2">
      <CheckCircle2 size={14} className="shrink-0" />
      <span>
        {synced.length} קבצים סונכרנו מ-Moodle · עודכן לאחרונה {formatted}
      </span>
      <Link href="/dashboard/moodle-sync" className="mr-auto text-emerald-300 hover:text-emerald-200 underline underline-offset-2 shrink-0">
        נהל סנכרון
      </Link>
    </div>
  )
}
