import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { isMaintenanceAllowedUsername, MAINTENANCE_MESSAGE } from "@/lib/maintenance"
import { isValidExtensionSignature, parseExtensionToken } from "@/lib/lms/extension-token"

/**
 * Auth for the three routes the browser extension calls from its own origin.
 * Those are excluded from proxy.ts's session gate (the extension holds no
 * session cookie), so each of them MUST call authenticateExtension() itself.
 */

export class ExtensionRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
    this.name = "ExtensionRequestError"
  }
}

const RECONNECT_MESSAGE =
  "החיבור לתוסף אינו בתוקף. הורד את הגרסה המעודכנת מהאתר, היכנס לחשבון ב-ai-student.online ופתח את התוסף שוב."

export function getAuthSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error("NEXTAUTH_SECRET is not set")
  return secret
}

export async function authenticateExtension(req: Request): Promise<{ id: string }> {
  const header = req.headers.get("authorization") ?? ""
  const parsed = header.startsWith("Bearer ") ? parseExtensionToken(header.slice(7).trim()) : null
  if (!parsed) throw new ExtensionRequestError(RECONNECT_MESSAGE, 401)

  const user = await prisma.user.findUnique({
    where: { id: parsed.userId },
    select: { id: true, username: true, passwordHash: true },
  })
  if (!user || !isValidExtensionSignature(parsed, user.passwordHash, getAuthSecret())) {
    throw new ExtensionRequestError(RECONNECT_MESSAGE, 401)
  }
  if (!isMaintenanceAllowedUsername(user.username)) {
    throw new ExtensionRequestError(MAINTENANCE_MESSAGE, 503)
  }
  return { id: user.id }
}

/**
 * The course an extension sync writes into: one the student is already
 * enrolled in, or the course derived from the Moodle page. The `moodle-`
 * prefix stops the second path from enrolling into an arbitrary catalog course.
 */
export async function resolveSyncCourse(
  userId: string,
  input: { targetCourseId?: string; courseCode?: string; courseName?: string }
) {
  if (input.targetCourseId) {
    const enrollment = await prisma.enrollment.findUnique({
      where: { userId_courseId: { userId, courseId: input.targetCourseId } },
      include: { course: true },
    })
    if (!enrollment) throw new ExtensionRequestError("הקורס לא נמצא ברשימת הקורסים שלך", 403)
    return enrollment.course
  }

  if (!input.courseCode?.startsWith("moodle-") || !input.courseName) {
    throw new ExtensionRequestError("Need either targetCourseId or a Moodle courseCode and courseName", 400)
  }
  return prisma.course.upsert({
    where: { courseCode: input.courseCode },
    create: { courseCode: input.courseCode, courseName: input.courseName },
    update: {},
  })
}

export function withCors(res: NextResponse) {
  res.headers.set("Access-Control-Allow-Origin", "*")
  res.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization")
  return res
}

export function preflight() {
  return withCors(new NextResponse(null, { status: 204 }))
}

/** Only deliberate errors reach the client; anything else stays in the server log. */
export function extensionErrorResponse(tag: string, error: unknown) {
  if (error instanceof ExtensionRequestError) {
    return withCors(NextResponse.json({ error: error.message }, { status: error.status }))
  }
  console.error(`[${tag}] failed:`, error)
  return withCors(NextResponse.json({ error: "אירעה שגיאה. נסה שוב מאוחר יותר." }, { status: 500 }))
}
