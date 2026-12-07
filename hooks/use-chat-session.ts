"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { readJson } from "@/lib/http"
import { prepareChatImage, type ChatImage } from "@/lib/chat-image"
import { isImage, isSupportedMaterial, MAX_IMAGES_PER_MESSAGE, UNSUPPORTED_FILE_MESSAGE } from "@/lib/upload-types"
import type { SourceChunk } from "@/components/chat/source-citations"

/**
 * The chat stream itself — messages, in-flight state, the NDJSON reader —
 * extracted from app/dashboard/[courseCode]/page.tsx. Pure behavior-
 * preserving extraction: same fetch, same streaming parse, same abort
 * handling. Documents/exam-dates live in use-course-documents.ts instead;
 * the two hooks don't share state.
 */

const DEFAULT_IMAGE_QUESTION = "הסבר לי מה מופיע בתמונה הזו, ועזור לי להבין אותה בהקשר של הקורס."

export type ChatMessage = { role: string; text: string; chunks?: SourceChunk[]; imagePreviews?: string[] }

const DEFAULT_GREETING: ChatMessage = {
  role: "assistant",
  text: "שלום! אני המורה הפרטי שלך לקורס זה. העלה חומרי לימוד, ואשמח ללמד אותך, להסביר ולענות על כל שאלה — מבוסס מדויק על החומר שהעלית.",
}

/** A student-facing provider choice from the model-picker UI — "automatic"
 * (null) lets the server's own routing (lib/llm/route.ts's chooseRoute)
 * decide as usual. Mirrors ManualProvider in lib/llm/route.ts. */
export type ManualProviderChoice = "claude" | "gemini" | "openai" | "groq" | null

const MANUAL_PROVIDER_STORAGE_KEY = "ai-student:manual-provider"

function readStoredManualProvider(): ManualProviderChoice {
  try {
    const value = localStorage.getItem(MANUAL_PROVIDER_STORAGE_KEY)
    return value === "claude" || value === "gemini" || value === "openai" || value === "groq" ? value : null
  } catch {
    return null
  }
}

type ChatStreamEvent =
  | { type: "sources"; chunks: SourceChunk[]; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string }

export function useChatSession(
  courseCode: string | undefined,
  /** Called with whichever non-image files were picked via the attach button
   * (PDF/TXT/audio/Word/PowerPoint): they're added to the course materials
   * instead of being sent as chat images. May fire with several files at once
   * when the student selects a mix of images and documents together. */
  onDocumentFile?: (files: File[]) => void
) {
  const [messages, setMessages] = useState<ChatMessage[]>([DEFAULT_GREETING])
  const [input, setInput] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [streamStarted, setStreamStarted] = useState(false)
  const [chatError, setChatError] = useState<{ message: string; retryText: string; images?: ChatImage[] } | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const [pendingImages, setPendingImages] = useState<ChatImage[]>([])
  const imageInputRef = useRef<HTMLInputElement>(null)
  // Lazy initializer (not an effect) so there's no flash of "automatic" on
  // first render before a stored preference loads.
  const [manualProvider, setManualProviderState] = useState<ManualProviderChoice>(() =>
    typeof window === "undefined" ? null : readStoredManualProvider()
  )

  const setManualProvider = useCallback((choice: ManualProviderChoice) => {
    setManualProviderState(choice)
    try {
      if (choice) localStorage.setItem(MANUAL_PROVIDER_STORAGE_KEY, choice)
      else localStorage.removeItem(MANUAL_PROVIDER_STORAGE_KEY)
    } catch {
      // Per-viewer convenience only — a storage failure (private window,
      // cleared site data) just means the choice doesn't persist.
    }
  }, [])

  // Restores the student's ongoing conversation for this course on mount
  // (and again if they navigate to a different course without a full page
  // reload) — without this, every page load started from the static
  // greeting even though every turn was already safely persisted server-side
  // (lib/rag/chat.ts), which read as "my chat history got deleted" even
  // though nothing was ever actually lost. Replaces the optimistic greeting
  // already showing once the fetch resolves; a brand-new course (no prior
  // session) just re-confirms the same greeting, so there's no flash either
  // way. Fails open to the greeting-only state — a hiccup loading history
  // should never block the student from starting a fresh conversation.
  useEffect(() => {
    if (!courseCode) return
    let cancelled = false
    fetch(`/api/chat/history?courseCode=${encodeURIComponent(courseCode)}`)
      .then((res) => readJson<{ sessionId: string | null; messages: { role: string; content: string }[] }>(res))
      .then((data) => {
        if (cancelled || !data) return
        if (data.messages.length > 0) {
          setMessages(data.messages.map((m) => ({ role: m.role, text: m.content })))
          setSessionId(data.sessionId)
        } else {
          setMessages([DEFAULT_GREETING])
          setSessionId(null)
        }
      })
      .catch(() => {
        // Non-fatal — the student can still chat, just without resuming
        // older turns this load.
      })
    return () => {
      cancelled = true
    }
  }, [courseCode])

  const sendMessage = useCallback(
    async (text: string, images?: ChatImage[]) => {
      if (!text.trim() || isLoading) return
      setChatError(null)
      setMessages((prev) => [...prev, { role: "user", text, imagePreviews: images?.map((img) => img.previewUrl) }])
      setIsLoading(true)
      setStreamStarted(false)

      const controller = new AbortController()
      abortControllerRef.current = controller

      // Tracks whether we've already pushed the assistant bubble for this
      // turn (created lazily on the first "sources" event, since sources
      // arrive before the first token — see app/api/chat/route.ts).
      let assistantMessagePushed = false

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            message: text,
            courseCode,
            sessionId,
            images: images?.length ? images.map((img) => ({ mimeType: img.mimeType, base64: img.base64 })) : undefined,
            manualProvider: manualProvider ?? undefined,
          }),
        })

        if (!response.ok || !response.body) {
          // Failures before the stream starts (auth, rate limit, validation)
          // come back as plain JSON, not NDJSON.
          const data = await readJson<{ error?: string }>(response)
          throw new Error(
            data?.error || `השרת נתקל בשגיאה (קוד ${response.status}). נסה שוב מאוחר יותר.`
          )
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split("\n")
          buffer = lines.pop() ?? ""

          for (const line of lines) {
            if (!line.trim()) continue
            const event = JSON.parse(line) as ChatStreamEvent

            if (event.type === "sources") {
              setSessionId(event.sessionId)
              assistantMessagePushed = true
              setMessages((prev) => [...prev, { role: "assistant", text: "", chunks: event.chunks }])
            } else if (event.type === "delta") {
              setStreamStarted(true)
              setMessages((prev) => {
                const next = [...prev]
                const last = next[next.length - 1]
                next[next.length - 1] = { ...last, text: last.text + event.text }
                return next
              })
            } else if (event.type === "error") {
              throw new Error(event.message)
            }
            // "done" needs no action — isLoading is cleared in `finally`.
          }
        }
      } catch (error) {
        if (controller.signal.aborted) {
          // User pressed "stop" — keep whatever partial answer streamed in.
        } else {
          const message = error instanceof Error ? error.message : "מתקשה להתחבר לשרת ה-AI."
          if (assistantMessagePushed) {
            // Drop the empty/partial bubble only if it never received any text.
            setMessages((prev) => {
              const last = prev[prev.length - 1]
              return last?.role === "assistant" && last.text === "" ? prev.slice(0, -1) : prev
            })
          }
          setChatError({ message, retryText: text, images })
        }
      } finally {
        setIsLoading(false)
        setStreamStarted(false)
        abortControllerRef.current = null
      }
    },
    [isLoading, courseCode, sessionId, manualProvider]
  )

  const handleSendMessage = () => {
    // Attached images are enough to send — with no typed question, ask the
    // tutor to explain them (the API requires a non-empty message).
    if ((!input.trim() && pendingImages.length === 0) || isLoading) return
    const text = input.trim() ? input : DEFAULT_IMAGE_QUESTION
    const images = pendingImages.length ? pendingImages : undefined
    setInput("")
    setPendingImages([])
    sendMessage(text, images)
  }

  const removePendingImage = (index: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== index))
  }

  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ""
    if (!files.length) return

    const imageFiles = files.filter((f) => isImage(f.name, f.type))
    const documentFiles = files.filter((f) => !isImage(f.name, f.type) && isSupportedMaterial(f.name, f.type))
    const unsupportedCount = files.length - imageFiles.length - documentFiles.length

    if (documentFiles.length && onDocumentFile) onDocumentFile(documentFiles)
    if (unsupportedCount > 0 && !documentFiles.length) {
      setChatError({ message: UNSUPPORTED_FILE_MESSAGE, retryText: "" })
    }

    if (!imageFiles.length) return
    // Silently cap rather than reject outright — picking slightly over the
    // limit (e.g. selecting a whole camera-roll folder) shouldn't block the
    // ones that do fit.
    const accepted = imageFiles.slice(0, Math.max(0, MAX_IMAGES_PER_MESSAGE - pendingImages.length))
    if (!accepted.length) return
    try {
      const prepared = await Promise.all(accepted.map(prepareChatImage))
      setPendingImages((prev) => [...prev, ...prepared])
    } catch (error) {
      setChatError({ message: error instanceof Error ? error.message : "לא ניתן לעבד את התמונה", retryText: "" })
    }
  }

  const handleStop = () => {
    abortControllerRef.current?.abort()
  }

  const handleRetry = () => {
    if (!chatError || !chatError.retryText) return
    const { retryText, images } = chatError
    setChatError(null)
    sendMessage(retryText, images)
  }

  return {
    messages,
    input,
    setInput,
    isLoading,
    streamStarted,
    chatError,
    pendingImages,
    removePendingImage,
    imageInputRef,
    manualProvider,
    setManualProvider,
    handleSendMessage,
    handlePickImage,
    handleStop,
    handleRetry,
  }
}
