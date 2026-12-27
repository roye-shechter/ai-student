import { prisma } from "@/lib/prisma"
import { ingestDocument } from "@/lib/rag/ingest"
import { isPdf, isTxt, isDocx, isPptx, isImage, extractViaOcr } from "@/lib/rag/extract-text"
import { extractDocxText, extractPptxText } from "@/lib/rag/extract-office"
import { sanitizeText } from "@/lib/rag/sanitize-text"

/**
 * Phase D.1/D.3 proof-of-concept only: takes a file the browser-extension
 * content script already downloaded (with the student's own Moodle session
 * cookie, same-origin — see extension/content.js) and base64-encoded, and
 * runs it through the exact same extraction + ingestDocument() pipeline as a
 * manual upload (app/api/upload/finalize/route.ts). Deliberately skips real
 * auth (matches by `username` only) and creates the Course row on the fly if
 * missing — this is NOT how Phase D.2 should authenticate the extension to a
 * real logged-in ai-student session; that needs a proper per-install token,
 * not a bare username in the request body.
 */

export type ExtensionImportInput = {
  username: string
  // Either an existing course the student already has (chosen in the popup
  // via GET /api/lms/my-courses), or a brand-new one to create — never both.
  targetCourseId?: string
  courseCode?: string
  courseName?: string
  fileName: string
  mimeType: string
  base64: string
}

export type ExtensionImportResult = {
  documentId: string
  courseId: string
  chunkCount: number
}

export async function importExtensionFile(input: ExtensionImportInput): Promise<ExtensionImportResult> {
  const user = await prisma.user.findUnique({ where: { username: input.username } })
  if (!user) {
    throw new Error(`Unknown username "${input.username}" — this PoC only matches an existing ai-student user by username.`)
  }

  let course
  if (input.targetCourseId) {
    course = await prisma.course.findUnique({ where: { id: input.targetCourseId } })
    if (!course) throw new Error(`Unknown targetCourseId "${input.targetCourseId}"`)
  } else {
    if (!input.courseCode || !input.courseName) {
      throw new Error("Need either targetCourseId or both courseCode and courseName")
    }
    course = await prisma.course.upsert({
      where: { courseCode: input.courseCode },
      create: { courseCode: input.courseCode, courseName: input.courseName },
      update: {},
    })
  }

  // A Course row alone never shows up anywhere in the UI — every course list
  // (the dashboard included) reads from Enrollment, exactly like a
  // student-created course (app/api/courses/route.ts). Without this, the
  // first sync silently created real, correctly-indexed Documents that the
  // student could never actually see on their own dashboard.
  await prisma.enrollment.upsert({
    where: { userId_courseId: { userId: user.id, courseId: course.id } },
    create: { userId: user.id, courseId: course.id, isActive: true },
    update: { isActive: true },
  })

  const bytes = Buffer.from(input.base64, "base64")
  if (bytes.byteLength === 0) {
    throw new Error(`"${input.fileName}" downloaded as 0 bytes`)
  }

  const mime = input.mimeType || ""
  const pdf = isPdf(input.fileName, mime)
  const txt = isTxt(input.fileName, mime)
  const docx = isDocx(input.fileName, mime)
  const pptx = isPptx(input.fileName, mime)
  const image = isImage(input.fileName, mime)

  let text: string
  if (txt) {
    text = new TextDecoder("utf-8").decode(bytes)
  } else if (pdf) {
    text = await extractViaOcr(bytes, "application/pdf")
  } else if (docx) {
    text = await extractDocxText(bytes)
  } else if (pptx) {
    text = await extractPptxText(bytes)
  } else if (image) {
    text = await extractViaOcr(bytes, mime || "image/jpeg")
  } else {
    throw new Error(`Unsupported file type for "${input.fileName}" (mime "${mime}") — only pdf/txt/docx/pptx/image are handled by this PoC`)
  }

  text = sanitizeText(text)
  if (!text.trim()) {
    throw new Error(`No readable text extracted from "${input.fileName}"`)
  }

  const fileType = pdf ? "pdf" : docx ? "docx" : pptx ? "pptx" : image ? "image" : "txt"
  const document = await prisma.document.create({
    data: {
      userId: user.id,
      courseId: course.id,
      title: input.fileName,
      fileType,
      fileSizeBytes: BigInt(bytes.byteLength),
      source: "moodle_extension",
    },
  })

  const { chunkCount } = await ingestDocument({
    userId: user.id,
    courseId: course.id,
    documentId: document.id,
    fileName: input.fileName,
    uploadTimestamp: document.createdAt.getTime(),
    text,
  })

  return { documentId: document.id, courseId: course.id, chunkCount }
}
