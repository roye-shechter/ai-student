import {
  CHAT_MODEL,
  GEMINI_VISUAL_FALLBACK_MODEL,
  GEMINI_VISUAL_MODEL,
  GROQ_QUICK_MODEL,
  HARD_CHAT_MODEL,
  OPENAI_CHAT_MODEL,
} from "@/lib/rag/clients"

/**
 * Picks which model answers a tutoring turn. Pure string/flag logic on
 * purpose: a router LLM call would add latency and cost to every message,
 * and the cheap heuristics below already separate the cases that matter.
 *
 *   visual       — the student attached an image (diagram, graph, handwritten
 *                  problem). Gemini has the strongest multimodal reading here.
 *   hard         — a genuinely multi-step or symbolic problem (equation,
 *                  integral, matrix, circuit, proof — see isNamedHardTask):
 *                  Opus with extended thinking + verified code execution.
 *   hard-light   — classifyComplexity flagged the message as math-heavy, but
 *                  only via the generic digit/operator-density fallback, not
 *                  an explicit task verb or symbol — i.e. it reads as plain
 *                  arithmetic ("17% מ-250", "12 כפול 7"), not a multi-step
 *                  problem. Still gets the same verified-code-execution +
 *                  second-model review as "hard", just on Sonnet instead of
 *                  Opus — most of the accuracy benefit at a fraction of the
 *                  cost for the common case, Opus reserved for when the extra
 *                  reasoning budget is actually likely to matter.
 *   quick        — a short definitional question where latency matters more
 *                  than long-form depth. A fast open-weight model on Groq.
 *   detailed     — the student explicitly asked for a thorough, example-heavy
 *                  explanation (see isDetailedRequest). OpenAI's chat models
 *                  aren't tuned toward brevity the way Claude/Gemini are, so
 *                  this is the one case where a different provider's house
 *                  style is actually the point, not just a cost/latency
 *                  trade-off — still a single model call, same as every
 *                  other route, so no added latency from cross-checking.
 *   standard     — everything else: the conversational tutor, Claude Sonnet.
 *   manual-*     — the student explicitly picked a provider from the chat's
 *                  model-picker UI, bypassing all of the above. Each one maps
 *                  to that provider's strongest available model — a manual
 *                  pick is "give me the best of X", not "give me the cheap
 *                  one". See manualRoute() below.
 */
export type Route =
  | "visual"
  | "hard"
  | "hard-light"
  | "quick"
  | "detailed"
  | "standard"
  | "manual-claude"
  | "manual-gemini"
  | "manual-openai"
  | "manual-groq"

/** A student-facing provider choice for the manual model picker — see manualRoute(). */
export type ManualProvider = "claude" | "gemini" | "openai" | "groq"

export type ModelTarget = { provider: "anthropic" | "gemini" | "groq" | "openai"; model: string }

export const ROUTE_TARGETS: Record<Route, ModelTarget> = {
  visual: { provider: "gemini", model: GEMINI_VISUAL_MODEL },
  hard: { provider: "anthropic", model: HARD_CHAT_MODEL },
  "hard-light": { provider: "anthropic", model: CHAT_MODEL },
  quick: { provider: "groq", model: GROQ_QUICK_MODEL },
  detailed: { provider: "openai", model: OPENAI_CHAT_MODEL },
  standard: { provider: "anthropic", model: CHAT_MODEL },
  "manual-claude": { provider: "anthropic", model: HARD_CHAT_MODEL },
  "manual-gemini": { provider: "gemini", model: GEMINI_VISUAL_MODEL },
  "manual-openai": { provider: "openai", model: OPENAI_CHAT_MODEL },
  "manual-groq": { provider: "groq", model: GROQ_QUICK_MODEL },
}

/** Maps a student's explicit model-picker choice to its Route — see the Route doc comment above. */
export function manualRoute(choice: ManualProvider): Route {
  return `manual-${choice}` as Route
}

/**
 * Tried in order after the primary model fails, before the standard Claude
 * path. Every route falls back to the ordinary conversational tutor
 * (standard) as a last resort — a partial/different answer beats none, and
 * this is especially relevant for the brand-new OpenAI integration and the
 * manual-pick routes, where a single provider outage shouldn't leave the
 * student with nothing.
 */
export const ROUTE_FALLBACKS: Record<Route, ModelTarget[]> = {
  visual: [{ provider: "gemini", model: GEMINI_VISUAL_FALLBACK_MODEL }],
  hard: [],
  "hard-light": [],
  quick: [],
  detailed: [{ provider: "anthropic", model: CHAT_MODEL }],
  standard: [],
  "manual-claude": [],
  "manual-gemini": [{ provider: "gemini", model: GEMINI_VISUAL_FALLBACK_MODEL }, { provider: "anthropic", model: CHAT_MODEL }],
  "manual-openai": [{ provider: "anthropic", model: CHAT_MODEL }],
  "manual-groq": [{ provider: "anthropic", model: CHAT_MODEL }],
}

/**
 * Quick answers are short by design, so they get a smaller context. This also
 * keeps the request under Groq's free-tier tokens-per-minute cap for typical turns.
 * "detailed" and "manual-openai" get a much larger ceiling than the standard
 * route's default (see MAX_OUTPUT_TOKENS_STANDARD in chat.ts) — the entire
 * point of routing there is an answer that isn't cut short.
 */
export const ROUTE_LIMITS: Partial<Record<Route, { topK: number; historyLimit: number; maxOutputTokens: number }>> = {
  quick: { topK: 3, historyLimit: 4, maxOutputTokens: 1536 },
  detailed: { topK: 8, historyLimit: 15, maxOutputTokens: 16000 },
  "manual-openai": { topK: 8, historyLimit: 15, maxOutputTokens: 16000 },
}

/** Models that stream without a long silent reasoning phase, so a missing first token means a hung provider. */
export const FIRST_TOKEN_TIMEOUT_MS: Partial<Record<Route, number>> = {
  quick: 8000,
  visual: 12000,
}

const HARD_MATH_SYMBOLS = /[∫∑∂√≈±×÷]|\\frac|\\int|\\sum|\\sqrt|\bd\/dx\b/i
const HARD_TASK_VERBS =
  /(חשב|פתור|הוכח|גזור|נגזרת|אינטגרל|מטריצ|משוואה|אופטימיזצי|מעגל חשמלי|נוסחה)/
const OPERATOR_CHARS = /[+\-*/=^]/g
const DIGIT_CHARS = /[0-9]/g

/**
 * True when the message explicitly names a multi-step/symbolic task (an
 * equation, an integral, a circuit, a proof...) rather than just containing
 * a lot of digits. Used to split "hard" from "hard-light" in chooseRoute —
 * see the Route doc comment above for why that distinction exists.
 */
function isNamedHardTask(message: string): boolean {
  return HARD_MATH_SYMBOLS.test(message) || HARD_TASK_VERBS.test(message)
}

export function classifyComplexity(message: string): "simple" | "hard" {
  if (isNamedHardTask(message)) {
    return "hard"
  }
  const digitCount = (message.match(DIGIT_CHARS) ?? []).length
  const operatorCount = (message.match(OPERATOR_CHARS) ?? []).length
  const density = message.length > 0 ? (digitCount + operatorCount) / message.length : 0
  if (digitCount >= 3 && density > 0.15) {
    return "hard"
  }
  return "simple"
}

const QUICK_MAX_CHARS = 140
const QUICK_DEFINITION = /(מה זה|מהו|מהי|הגדר|מה פירוש|what is|define)/i
// Anything asking for explanation, reasoning or comparison needs the depth of
// the standard tutor, even when the question is short.
const NEEDS_DEPTH = /(הסבר|תסביר|למה|איך|הבדל|השווה|דוגמה|compare|why|how)/i

// A student explicitly asking for something long/thorough/example-heavy —
// "give me a full lesson", "in detail", "with lots of examples" — rather
// than just any explanation request (NEEDS_DEPTH above already covers the
// ordinary case, which stays on Claude). This is a narrower, stronger
// signal on purpose: it should catch "תן לי שיעור מלא ומפורט עם דוגמאות",
// not every "תסביר למה" (NEEDS_DEPTH catches that already, without the cost
// of a different provider).
const DETAILED_REQUEST =
  /(הסבר(ה)? מפורט|תסביר.*(לעומק|באריכות|בפירוט)|שיעור (מלא|פרטי מלא)|הרבה דוגמאות|כמה שיותר דוגמאות|תרחיב|באריכות|detailed explanation|in depth|in detail|go deeper)/i

export function isDetailedRequest(message: string): boolean {
  return DETAILED_REQUEST.test(message)
}

export function chooseRoute(message: string, options: { hasImage: boolean }): Route {
  if (options.hasImage) return "visual"
  if (classifyComplexity(message) === "hard") {
    return isNamedHardTask(message) ? "hard" : "hard-light"
  }
  if (message.length <= QUICK_MAX_CHARS && QUICK_DEFINITION.test(message) && !NEEDS_DEPTH.test(message)) {
    return "quick"
  }
  if (isDetailedRequest(message)) return "detailed"
  return "standard"
}

// Mirrors the exact phrasings tutor-prompt.ts's confusion-handling bullet
// already names, plus a couple of close synonyms. This is a *reinforcement*
// signal, not a replacement for the model's own judgment — the static
// prompt still carries the general instruction for phrasings this misses;
// this just makes the common, reliably-detectable case land with certainty
// instead of hoping the model notices it buried in a growing system prompt.
// Kept deterministic and cheap on purpose, same reasoning as chooseRoute's
// own doc comment: a classifier LLM call on every turn isn't worth it for
// something a plain regex already catches well.
const CONFUSION_SIGNAL = /(לא הבנתי|לא מבין|עדיין לא ברור|לא ברור לי|מבולבל|תסביר שוב)/

export function isConfusionSignal(message: string): boolean {
  return CONFUSION_SIGNAL.test(message)
}
