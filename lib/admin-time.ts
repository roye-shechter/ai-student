/**
 * Time helpers for the admin panel. Every day bucket and timestamp the admin
 * sees is in Israel time: a call at 01:30 on the 7th belongs to the 7th here,
 * not the 6th as it would when bucketed by UTC. Pure functions, so both the
 * API routes and the client components can import them.
 */
export const ADMIN_TIME_ZONE = "Asia/Jerusalem"

const DAY_MS = 24 * 60 * 60 * 1000

/** "YYYY-MM-DD" for the calendar day (Israel time) that contains `date`. */
export function israelDayKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ADMIN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

/** Day keys for the last `days` calendar days (Israel time), oldest first, ending today. */
export function recentDayKeys(days: number, now: Date = new Date()): string[] {
  return Array.from({ length: days }, (_, i) => israelDayKey(new Date(now.getTime() - (days - 1 - i) * DAY_MS)))
}

/** Short day label for chart axes, e.g. "7 באוק׳". */
export function formatDayLabel(dayKey: string): string {
  // Noon UTC is the same calendar day in Israel, so the key can't slip a day.
  return new Intl.DateTimeFormat("he-IL", { timeZone: ADMIN_TIME_ZONE, day: "numeric", month: "short" }).format(
    new Date(`${dayKey}T12:00:00Z`)
  )
}

/** Full day label for tables, e.g. "7 באוקטובר 2026". */
export function formatDayLong(dayKey: string): string {
  return new Intl.DateTimeFormat("he-IL", {
    timeZone: ADMIN_TIME_ZONE,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(`${dayKey}T12:00:00Z`))
}

/**
 * Dollar-to-shekel rate used before the live rate has loaded, or if
 * lib/exchange-rate.ts's fetch fails. The admin UI normally uses the live
 * rate (see lib/use-exchange-rate.ts's useUsdToIlsRate hook) — this is only
 * the safety net, not what's actually shown day to day.
 */
export const FALLBACK_USD_TO_ILS = 3.7

/** Cost in shekels, e.g. "₪0.55". Pass null when the call had no token usage.
 * `rate` defaults to the fixed fallback — pass the live rate from
 * useUsdToIlsRate() wherever one is available. */
export function formatIls(usd: number | null, rate: number = FALLBACK_USD_TO_ILS): string {
  if (usd === null) return "—"
  const ils = usd * rate
  if (ils === 0) return "₪0"
  return ils < 0.01 ? `₪${ils.toFixed(4)}` : `₪${ils.toFixed(2)}`
}

/** Exact timestamp down to the second, e.g. "7 באוק׳ 2026, 14:03:27". */
export function formatDateTimeSeconds(value: Date | string): string {
  return new Intl.DateTimeFormat("he-IL", {
    timeZone: ADMIN_TIME_ZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value))
}

export const ROUTE_LABELS: Record<string, string> = {
  standard: "שיחה רגילה",
  hard: "מתמטיקה / הנדסה קשה",
  "hard-light": "חישוב קל",
  visual: "שאלה עם תמונה",
  quick: "שאלה קצרה",
  detailed: "הסבר מפורט (OpenAI)",
  verify: "בדיקה נוספת",
  quiz: "מבחנים",
  "manual-claude": "בחירה ידנית — Claude",
  "manual-gemini": "בחירה ידנית — Gemini",
  "manual-openai": "בחירה ידנית — OpenAI",
  "manual-groq": "בחירה ידנית — מהיר",
}

export const ACTIVITY_LABELS: Record<string, string> = {
  login: "התחברות",
  course_created: "יצירת קורס",
  document_uploaded: "העלאת מסמך",
  quiz_completed: "השלמת מבחן תרגול",
}

/** Token counts in K/M, e.g. "12.5K". */
export function formatTokens(value: number): string {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value)
}

/**
 * Human-friendly duration, picking the roundest unit that still reads
 * precisely: "42 שניות" under a minute, "17 דקות" under an hour, "3 שעות
 * ו-12 דקות" (or just "3 שעות" with no remainder) beyond that. Replaces a
 * previous version that always showed the raw seconds count — fine for a
 * handful of seconds, unreadable for a real study session ("25,980 שניות").
 */
export function formatSeconds(value: number | null): string {
  if (value === null) return "—"
  const totalSeconds = Math.max(0, Math.round(value))
  if (totalSeconds < 60) return `${totalSeconds} שניות`
  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes < 60) return `${totalMinutes} דקות`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours} שעות ו-${minutes} דקות` : `${hours} שעות`
}
