"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Sparkles, X } from "lucide-react"

/** Bump this whenever there's a new feature worth announcing — a fresh id
 * makes the banner reappear even for someone who dismissed an older one. */
const FEATURE_ID = "moodle-sync-2026-12"
const STORAGE_KEY = `dismissed-feature:${FEATURE_ID}`

/** One-time "what's new" banner on the main dashboard, dismissible and
 * remembered in localStorage — not a Moodle-sourced notification like
 * components/lms-updates-card.tsx, but an announcement about the app itself. */
export function NewFeatureBanner() {
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    queueMicrotask(() => setDismissed(localStorage.getItem(STORAGE_KEY) === "1"))
  }, [])

  if (dismissed) return null

  const dismiss = () => {
    localStorage.setItem(STORAGE_KEY, "1")
    setDismissed(true)
  }

  return (
    <div className="dash-course-card relative glass-panel border border-[#ff7a3d]/30 rounded-sm p-5 flex items-start gap-3">
      <Sparkles className="text-[#ffb066] shrink-0 mt-0.5" size={20} />
      <div className="flex-1 space-y-1.5">
        <p className="text-sm font-semibold text-[#ffb066]">חדש: סנכרון אוטומטי עם Moodle</p>
        <p className="text-sm text-neutral-300">
          אפשר עכשיו לסנכרן קבצים, הודעות ומועדים ישירות מ-Moodle לתוך הקורס שלך — מועדי בחינה והגשה
          מופיעים בלוח השנה כאן למעלה בשני צבעים, ויש מסך הודעות ייעודי שמרכז הכול.
        </p>
        <div className="flex items-center gap-4 pt-1">
          <Link href="/dashboard/moodle-sync" className="text-sm text-[#ffb066] hover:text-[#ff7a3d] underline underline-offset-2">
            איך מתקינים ←
          </Link>
          <Link href="/dashboard/notifications" className="text-sm text-neutral-400 hover:text-[#ffb066] underline underline-offset-2">
            למסך ההודעות ←
          </Link>
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="text-neutral-500 hover:text-[#ffb066] transition-colors shrink-0"
        aria-label="סגור הודעה"
      >
        <X size={16} />
      </button>
    </div>
  )
}
