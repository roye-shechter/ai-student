import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { authenticateExtension, extensionErrorResponse, preflight, withCors } from "@/lib/lms/extension-auth"

/**
 * Lets the moodle-extension popup show "sync into which of your existing
 * courses?". Excluded from proxy.ts's session gate; authenticated by the
 * extension token (lib/lms/extension-auth.ts).
 */

export const runtime = "nodejs"

export const OPTIONS = preflight

export async function GET(req: Request) {
  try {
    const user = await authenticateExtension(req)
    const enrollments = await prisma.enrollment.findMany({
      where: { userId: user.id, isActive: true },
      include: { course: { select: { id: true, courseCode: true, courseName: true } } },
      orderBy: { course: { courseName: "asc" } },
    })

    return withCors(
      NextResponse.json({
        courses: enrollments.map((e) => ({
          id: e.course.id,
          courseCode: e.course.courseCode,
          courseName: e.course.courseName,
        })),
      })
    )
  } catch (error) {
    return extensionErrorResponse("lms/my-courses", error)
  }
}
