"use client"

import { useEffect, useRef, useState } from "react"
import { Brain, Check } from "lucide-react"
import type { ManualProviderChoice } from "@/hooks/use-chat-session"

/**
 * Lets a student override the tutor's automatic model routing (lib/llm/route.ts)
 * and pick a provider explicitly — "give me Gemini's take", "I want the long,
 * detailed OpenAI answer", etc. Automatic (the default) still runs the usual
 * per-message heuristic; picking one here bypasses it for every message sent
 * while the choice is active. Persisted per-browser via useChatSession's own
 * localStorage handling — this component only renders the current value.
 */
const OPTIONS: { value: ManualProviderChoice; label: string; description: string }[] = [
  { value: null, label: "אוטומטי", description: "המערכת בוחרת לבד את המודל הכי מתאים לכל שאלה" },
  { value: "claude", label: "Claude", description: "הסברים מובנים ומדויקים, חזק בחשיבה ותכנות" },
  { value: "gemini", label: "Gemini", description: "הכי חזק בקריאת תמונות, דיאגרמות וכתב יד" },
  { value: "openai", label: "OpenAI", description: "תשובות ארוכות ומפורטות, בלי לקצר במילים" },
  { value: "groq", label: "מהיר", description: "תשובה קצרה וזריזה לשאלות פשוטות" },
]

export function ModelPicker({
  value,
  onChange,
  disabled,
}: {
  value: ManualProviderChoice
  onChange: (choice: ManualProviderChoice) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onClickOutside)
    document.addEventListener("keydown", onEscape)
    return () => {
      document.removeEventListener("mousedown", onClickOutside)
      document.removeEventListener("keydown", onEscape)
    }
  }, [open])

  const current = OPTIONS.find((o) => o.value === value) ?? OPTIONS[0]

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-label={`בחירת מודל לתשובה (נוכחי: ${current.label})`}
        aria-expanded={open}
        title={`מודל נוכחי: ${current.label}`}
        className={`flex items-center justify-center h-12 w-12 rounded-full border transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed ${
          value
            ? "border-[#ff7a3d]/70 text-[#ffb066] bg-[#2a2015]"
            : "bg-[#161b26] hover:bg-[#242b3a] text-[#8b93a3] hover:text-[#ffb066] border-[#242b3a]"
        }`}
      >
        <Brain size={18} />
      </button>

      {open && (
        <div
          dir="rtl"
          role="menu"
          className="absolute bottom-full right-0 mb-2 w-72 glass-panel border border-[#242b3a] rounded-sm shadow-2xl shadow-black/40 overflow-hidden z-20"
        >
          <div className="px-3 py-2 border-b border-[#242b3a] text-xs text-neutral-400">
            איזה מודל יענה על השאלה שלך?
          </div>
          {OPTIONS.map((opt) => (
            <button
              key={opt.label}
              type="button"
              role="menuitemradio"
              aria-checked={value === opt.value}
              onClick={() => {
                onChange(opt.value)
                setOpen(false)
              }}
              className="w-full text-right px-3 py-2.5 hover:bg-[#161b26] transition-colors duration-200 flex items-start gap-2"
            >
              <span className="mt-1 w-4 shrink-0">
                {value === opt.value && <Check size={14} className="text-[#ff7a3d]" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm text-white">{opt.label}</span>
                <span className="block text-xs text-neutral-500 leading-snug">{opt.description}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
