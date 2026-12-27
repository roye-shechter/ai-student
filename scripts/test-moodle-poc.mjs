/**
 * Phase D.1 proof-of-concept (see
 * reports/אינטגרציית Moodle - מחקר ותכנון.md, סעיף י"ב): proves the full
 * chain — Moodle Web Services token -> list courses -> read course contents
 * -> download one real file -> extract its text -> existing ingestDocument()
 * (unchanged) -> a chat query that retrieves it back — against a REAL Moodle
 * instance. This is deliberately NOT a unit test: it needs a real wstoken
 * from a real Moodle site, which this script cannot obtain on its own (see
 * the "no credentials" branch below for why, and what to do instead).
 *
 * Needs: MOODLE_BASE_URL, MOODLE_WS_TOKEN (plus DATABASE_URL + OPENAI_API_KEY
 * already required by the RAG pipeline, and GEMINI_API_KEY if the first file
 * found happens to be a PDF/image, since OCR extraction uses Gemini).
 *
 * Run with: npx tsx scripts/test-moodle-poc.mjs
 *
 * Writes/cleans up its own temporary User/Course/Document rows only — never
 * touches real user data (same convention as scripts/test-rag.mjs).
 */
import "dotenv/config"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { getSiteInfo, getUserCourses, getCourseContents, downloadFile } from "../lib/lms/connectors/moodle-token.ts"
import { isPdf, isTxt, isDocx, isPptx, extractViaOcr } from "../lib/rag/extract-text.ts"
import { extractDocxText, extractPptxText } from "../lib/rag/extract-office.ts"
import { ingestDocument } from "../lib/rag/ingest.ts"
import { retrieveContext } from "../lib/rag/chat.ts"
import { prisma } from "../lib/prisma.ts"

const baseUrl = process.env.MOODLE_BASE_URL
const token = process.env.MOODLE_WS_TOKEN

if (!baseUrl || !token) {
  console.log(`
לא הוגדרו MOODLE_BASE_URL / MOODLE_WS_TOKEN — ה-POC הזה לא יכול להמציא אותם לבד.

למה: זה בדיוק הממצא המרכזי של דוח המחקר (ג.1) — טוקן-Web-Services הוא פרטי-
גישה אמיתיים למוסד-לימודים אמיתי, ולא ניתן/נכון לנחש או "לפרוץ" אותם, גם לא
מול אתר-דמו ציבורי של Moodle (ניסיון בדיקה אחד מול school.moodledemo.net עם
אישורי-ברירת-המחדל המקובלים נכשל — ככל-הנראה אין לאתר-הדמו הזה Web Services
מופעלות, בדיוק כפי שהמחקר חוזה שקורה ברוב ההתקנות כברירת-מחדל).

כדי להריץ את ה-POC הזה בפועל נגד Moodle אמיתי, צריך אחת משתי אלה:

  1. גישה אישית שלך ל-Moodle של מוסד-לימודים (שלך, או של מוסד משתף-פעולה):
     היכנס ל-Preferences -> Security keys (או Personal access tokens, בגרסאות
     חדשות) וצור טוקן בעצמך שם — הסקריפט הזה לעולם לא מבקש ממך סיסמה, רק
     טוקן שאתה כבר יצרת.
  2. התקנת Moodle משלך לבדיקה (למשל Docker: https://hub.docker.com/r/bitnami/moodle)
     עם Web Services מופעלות ידנית (Site administration -> Advanced features).

לאחר שיש טוקן: הוסף ל-.env.local
  MOODLE_BASE_URL="https://your-moodle-instance.com"
  MOODLE_WS_TOKEN="the-token-you-created"
והרץ שוב: npx tsx scripts/test-moodle-poc.mjs
`)
  process.exit(0)
}

console.log(`מתחבר ל-Moodle: ${baseUrl}`)

const siteInfo = await getSiteInfo(baseUrl, token)
console.log(`✓ core_webservice_get_site_info: אתר "${siteInfo.siteName}", משתמש ${siteInfo.fullName} (#${siteInfo.userId})`)
console.log(`  ${siteInfo.functions.length} פונקציות זמינות לטוקן הזה`)

const courses = await getUserCourses(baseUrl, token, siteInfo.userId)
console.log(`✓ core_enrol_get_users_courses: ${courses.length} קורסים`)
assert.ok(courses.length > 0, "המשתמש לא רשום לאף קורס — אין מה לייבא")
for (const c of courses.slice(0, 5)) console.log(`  - [${c.id}] ${c.fullName} (${c.shortName})`)

let picked = null
for (const course of courses) {
  const sections = await getCourseContents(baseUrl, token, course.id)
  const totalFiles = sections.reduce((n, s) => n + s.modules.reduce((m, mod) => m + mod.files.length, 0), 0)
  console.log(`✓ core_course_get_contents: קורס "${course.shortName}" — ${sections.length} סקשנים, ${totalFiles} קבצים`)
  for (const section of sections) {
    for (const mod of section.modules) {
      for (const file of mod.files) {
        const mime = file.mimeType ?? ""
        if (!picked && (isTxt(file.fileName, mime) || isPdf(file.fileName, mime) || isDocx(file.fileName, mime) || isPptx(file.fileName, mime))) {
          picked = { course, file }
        }
      }
    }
  }
  if (picked) break
}
assert.ok(picked, "לא נמצא אף קובץ נתמך (txt/pdf/docx/pptx) באף קורס")
console.log(`\n→ נבחר לבדיקה: "${picked.file.fileName}" מתוך "${picked.course.shortName}"`)

const { bytes, contentType } = await downloadFile(picked.file.fileUrl, token)
console.log(`✓ הורד בהצלחה: ${bytes.length} bytes, content-type ${contentType}`)

const pickedMime = picked.file.mimeType ?? ""
let text
if (isTxt(picked.file.fileName, pickedMime)) {
  text = Buffer.from(bytes).toString("utf-8")
} else if (isPdf(picked.file.fileName, pickedMime)) {
  text = await extractViaOcr(bytes, "application/pdf")
} else if (isDocx(picked.file.fileName, pickedMime)) {
  text = await extractDocxText(bytes)
} else if (isPptx(picked.file.fileName, pickedMime)) {
  text = await extractPptxText(bytes)
} else {
  throw new Error("unreachable — picked file had an unsupported type")
}
assert.ok(text.trim().length > 0, "חילוץ-הטקסט החזיר מחרוזת ריקה")
console.log(`✓ חולץ טקסט: ${text.length} תווים (התחלה: "${text.slice(0, 80).replace(/\n/g, " ")}...")`)

// --- מעבר ל-DB זמני: אותה מוסכמה בדיוק כמו scripts/test-rag.mjs ---
const suffix = randomUUID().slice(0, 8)
const user = await prisma.user.create({
  data: { email: `moodle-poc-${suffix}@example.com`, username: `moodle-poc-${suffix}` },
})
const course = await prisma.course.create({
  data: {
    courseCode: `moodle-poc-${suffix}`,
    courseName: `[POC] ${picked.course.fullName}`,
    moodleCourseId: `poc-${picked.course.id}-${suffix}`,
  },
})

try {
  const doc = await prisma.document.create({
    data: {
      userId: user.id,
      courseId: course.id,
      title: picked.file.fileName,
      fileType: contentType,
    },
  })

  await ingestDocument({
    userId: user.id,
    courseId: course.id,
    documentId: doc.id,
    fileName: picked.file.fileName,
    uploadTimestamp: Date.now(),
    text,
  })
  console.log(`✓ ingestDocument() (ללא שינוי בפייפליין הקיים) — המסמך הוטמע בהצלחה`)

  const { chunks } = await retrieveContext({ userId: user.id, courseId: course.id, query: text.slice(0, 200), topK: 3 })
  assert.ok(chunks.length > 0, "retrieveContext() לא החזיר שום chunk אחרי ייבוא Moodle אמיתי")
  console.log(`✓ retrieveContext() מחזיר ${chunks.length} chunks מהחומר שיובא מ-Moodle — השרשרת המלאה עובדת`)

  console.log("\n✅ POC עבר בהצלחה: Moodle -> הורדה -> חילוץ -> ingestDocument() -> retrieval, קצה-לקצה, מול מוסד אמיתי.")
} finally {
  await prisma.document.deleteMany({ where: { userId: user.id } }).catch(() => {})
  await prisma.course.delete({ where: { id: course.id } }).catch(() => {})
  await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
  await prisma.$disconnect()
}
