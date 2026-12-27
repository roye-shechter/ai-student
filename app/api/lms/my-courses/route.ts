import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

/**
 * Phase D.1/D.3 PoC endpoint — lets the moodle-extension popup show "sync
 * into which of your existing courses?" instead of silently creating a new
 * Course row per Moodle course every time. Same PoC-only caveats as
 * /api/lms/extension-import (plain `username` matching, no real auth,
 * excluded from proxy.ts's session gate — see that route's comment).
 */

export const runtime = "nodejs"

function withCors(res: NextResponse) {
  res.headers.set("Access-Control-Allow-Origin", "*")
  res.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS")
  res.headers.set("Access-Control-Allow-Headers", "Content-Type")
  return res
}

export async function OPTIONS() {
  return withCors(new NextResponse(null, { status: 204 }))
}

export async function GET(req: Request) {
  try {
    const username = new URL(req.url).searchParams.get("username")?.trim()
    if (!username) {
      return withCors(NextResponse.json({ error: "Missing username" }, { status: 400 }))
    }

    const user = await prisma.user.findUnique({ where: { username } })
    if (!user) {
      return withCors(NextResponse.json({ error: `Unknown username "${username}"` }, { status: 404 }))
    }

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
    console.error("[lms/my-courses] failed:", error)
    return withCors(NextResponse.json({ error: "Unknown error" }, { status: 500 }))
  }
}
