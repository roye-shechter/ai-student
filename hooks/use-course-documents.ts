"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { upload } from "@vercel/blob/client"
import { readJson } from "@/lib/http"
import { isAudio, isSupportedMaterial, resolveContentType, MAX_AUDIO_BYTES, MAX_DOC_BYTES, UNSUPPORTED_FILE_MESSAGE } from "@/lib/upload-types"
import { nameWithoutExtension } from "@/components/name-document-dialog"
import type { ExamDateEntry } from "@/components/exam-dates-card"

/** How many files upload in parallel when several are selected at once —
 * fast without hammering the embedding pipeline with a burst of concurrent
 * ingestion jobs for the same user. */
const UPLOAD_CONCURRENCY = 3

/**
 * Course info, uploaded materials, and exam dates for the course page —
 * extracted from app/dashboard/[courseCode]/page.tsx (was ~670 lines doing
 * this, chat, and the board/fullscreen UI all in one component). Pure
 * behavior-preserving extraction: same requests, same state shape, same
 * polling. Chat lives in use-chat-session.ts instead — the two don't share
 * state, so splitting them doesn't need prop-drilling between the hooks.
 */

export type CourseInfo = {
  id: string
  courseCode: string
  courseName: string
  description: string | null
}

export type CourseDocument = {
  id: string
  title: string
  fileType: string | null
  chunkCount: number
  status: string
  /** True for a PDF ingested before the 2026-12-07 extraction fix (see
   * lib/rag/extract-text.ts) — its stored text may have corrupted Hebrew/
   * numbers and can't be auto-repaired, so the UI nudges a re-upload. */
  needsReupload: boolean
  /** "upload" (manual, the default) | "moodle_extension" — see
   * lib/lms/extension-import.ts. Lets the course page show a "synced from
   * Moodle" signal without guessing it from title/fileType. */
  source: string
  createdAt: string
}

function isAudioFile(file: File): boolean {
  return file.type.startsWith("audio/") || isAudio(file.name, file.type)
}

export function useCourseDocuments(courseCode: string | undefined) {
  const [course, setCourse] = useState<CourseInfo | null>(null)
  const [documents, setDocuments] = useState<CourseDocument[]>([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [examDates, setExamDates] = useState<ExamDateEntry[]>([])

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadStatus, setUploadStatus] = useState<string | null>(null)
  const [pendingFile, setPendingFile] = useState<File | null>(null)

  // Load the course's display info + this user's previously uploaded documents.
  const loadDocuments = useCallback(async () => {
    if (!courseCode) return
    try {
      const res = await fetch(`/api/documents?courseCode=${encodeURIComponent(courseCode)}`)
      // Guard against non-JSON (HTML error page) responses so a server crash
      // surfaces a clean message instead of throwing "Unexpected token '<'".
      const data = await readJson<{ course?: CourseInfo; documents?: CourseDocument[]; error?: string }>(res)
      if (!res.ok || !data) {
        throw new Error(data?.error || `טעינת המסמכים נכשלה (קוד ${res.status})`)
      }
      setCourse(data.course ?? null)
      setDocuments(data.documents ?? [])
      setDocsError(null)
    } catch (error) {
      setDocsError(error instanceof Error ? error.message : "אירעה שגיאה")
    } finally {
      setDocsLoading(false)
    }
  }, [courseCode])

  // Fetch-on-mount via a reusable, re-callable loader (also passed as
  // onChanged to child dialogs to trigger a refresh after upload) is the
  // correct shape here; the rule below can't tell "sets state after an
  // awaited fetch" apart from a literal synchronous setState call.
  // Pre-existing pattern elsewhere in the codebase too (app/admin/page.tsx),
  // not something this hook introduced.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadDocuments()
  }, [loadDocuments])

  // Depends on the `course` object itself (not a derived `course?.id`
  // expression) on purpose — a dependency array entry computed via optional
  // chaining is a known mismatch for the React Compiler's own dependency
  // inference, which was causing it to bail on optimizing this component
  // entirely (confirmed via `npm run lint`'s
  // react-hooks/preserve-manual-memoization warning before this fix).
  const loadExamDates = useCallback(async () => {
    const courseId = course?.id
    if (!courseId) return
    try {
      const res = await fetch(`/api/courses/${courseId}/exam-dates`)
      const data = await readJson<{ examDates?: ExamDateEntry[] }>(res)
      if (res.ok && data) setExamDates(data.examDates ?? [])
    } catch {
      // Non-critical — the card just shows every slot as unset.
    }
  }, [course])

  // Same reasoning as loadDocuments's effect above.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadExamDates()
  }, [loadExamDates])

  // While any document is still being processed in the background (see
  // app/api/upload/finalize/route.ts's after()), keep refreshing the list so
  // the existing StatusBadge moves from "ממתין"/"מעבד" to "מאונדקס"/"נכשל"
  // on its own, without a manual reload.
  useEffect(() => {
    const hasPending = documents.some((d) => d.status === "pending" || d.status === "processing")
    if (!hasPending) return
    const interval = setInterval(loadDocuments, 3000)
    return () => clearInterval(interval)
  }, [documents, loadDocuments])

  // Core upload+finalize round-trip for one file, with no state management
  // of its own — handleUpload (single file) and handleUploadMany (several
  // at once) each wrap this with the status/progress reporting that fits
  // their case.
  const uploadOne = async (file: File, title: string): Promise<void> => {
    // The browser PUTs the file straight to Vercel Blob storage — it never
    // passes through our own server, so there's no platform request-body
    // size limit to worry about.
    const blob = await upload(file.name, file, {
      access: "private",
      // Browsers often report an empty/unusual MIME type; the token route
      // only accepts known ones, so send the one implied by the extension.
      contentType: resolveContentType(file.name, file.type),
      handleUploadUrl: "/api/upload/token",
    })

    const response = await fetch("/api/upload/finalize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blobUrl: blob.url, fileName: file.name, title, courseCode }),
    })

    // The server can fail before our JSON handler runs and return an HTML
    // error page. readJson() returns null for non-JSON, so we surface the
    // backend's error message (or a status-based one) instead of crashing.
    const data = await readJson<{ error?: string; title?: string }>(response)
    if (!response.ok || !data) {
      throw new Error(
        data?.error || `השרת נתקל בשגיאה (קוד ${response.status}). נסה שוב מאוחר יותר.`
      )
    }
  }

  const handleUpload = async (file: File, title: string) => {
    setIsUploading(true)
    setUploadStatus(
      isAudioFile(file)
        ? `מעלה את ההקלטה "${title}"...`
        : `מעלה את "${title}"...`
    )
    try {
      await uploadOne(file, title)
      setUploadStatus(null)
      await loadDocuments() // refresh the persistent list from the DB (shows "ממתין"/"מעבד" immediately)
    } catch (error) {
      setUploadStatus(error instanceof Error ? error.message : "אירעה שגיאה בהעלאת המסמך")
    } finally {
      setIsUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  // Several files picked at once: skip the per-file naming dialog (too much
  // friction for 6 files) and use each filename directly as its title —
  // still editable afterward like any other document. Uploads run with
  // limited concurrency so it's fast without firing a burst of simultaneous
  // ingestion jobs. One file's failure doesn't stop the rest.
  const handleUploadMany = async (files: File[]) => {
    setIsUploading(true)
    const total = files.length
    let done = 0
    const errors: string[] = []
    setUploadStatus(`מעלה ${total} קבצים... (0/${total})`)

    const queue = [...files]
    const worker = async () => {
      while (queue.length) {
        const file = queue.shift()
        if (!file) return
        const title = nameWithoutExtension(file.name)
        try {
          await uploadOne(file, title)
        } catch (error) {
          errors.push(`${title}: ${error instanceof Error ? error.message : "שגיאה"}`)
        }
        done += 1
        setUploadStatus(`מעלה קבצים... (${done}/${total})`)
      }
    }
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, total) }, worker))

    setUploadStatus(
      errors.length
        ? `הועלו ${total - errors.length} מתוך ${total} קבצים בהצלחה. ${errors.join(" | ")}`
        : null
    )
    setIsUploading(false)
    if (fileInputRef.current) fileInputRef.current.value = ""
    await loadDocuments()
  }

  function validateFiles(files: File[]): { valid: File[]; errorMessage: string | null } {
    const valid: File[] = []
    const errors: string[] = []
    for (const file of files) {
      if (!isSupportedMaterial(file.name, file.type)) {
        errors.push(`${file.name}: ${UNSUPPORTED_FILE_MESSAGE}`)
        continue
      }
      const limit = isAudioFile(file) ? MAX_AUDIO_BYTES : MAX_DOC_BYTES
      if (file.size > limit) {
        errors.push(`${file.name}: הקובץ גדול מדי (${Math.round(file.size / 1024 / 1024)}MB, מקסימום ${limit / 1024 / 1024}MB)`)
        continue
      }
      valid.push(file)
    }
    return { valid, errorMessage: errors.length ? errors.join(" | ") : null }
  }

  // Picking a single file doesn't upload it immediately — it opens
  // NameDocumentDialog first (required naming step). Picking several at
  // once skips straight to handleUploadMany (filenames as titles — see
  // there). Shared by the materials picker and the chat's attach button
  // (for whichever non-image files it hands off — see use-chat-session.ts's
  // handlePickImage).
  const selectFiles = (files: File[]) => {
    const { valid, errorMessage } = validateFiles(files)
    if (errorMessage) setUploadStatus(errorMessage)
    if (valid.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = ""
      return
    }
    if (!errorMessage) setUploadStatus(null)
    if (valid.length === 1) {
      setPendingFile(valid[0])
    } else {
      handleUploadMany(valid)
    }
  }

  const onFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (files.length) selectFiles(files)
  }

  const handleNameConfirm = (title: string) => {
    const file = pendingFile
    setPendingFile(null)
    if (file) handleUpload(file, title)
  }

  const handleNameCancel = () => {
    setPendingFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ""
  }

  return {
    course,
    documents,
    docsLoading,
    docsError,
    loadDocuments,
    examDates,
    loadExamDates,
    fileInputRef,
    isUploading,
    uploadStatus,
    pendingFile,
    selectFiles,
    onFileSelected,
    handleNameConfirm,
    handleNameCancel,
  }
}
