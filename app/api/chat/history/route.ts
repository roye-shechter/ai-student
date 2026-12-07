import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

/**
 * Restores a student's ongoing conversation for a course. Without this, the
 * chat UI always started from the static greeting on every page load/reload
 * — even though every turn was already safely persisted (lib/rag/chat.ts
 * persists both sides of a turn before it's done streaming) — so leaving a
 * session mid-conversation and coming back looked exactly like data loss,
 * even though nothing was ever actually lost server-side.
 *
 * Returns the most recent ChatSession's last HISTORY_DISPLAY_LIMIT messages
 * (oldest-first) plus that session's id, so a message sent right after
 * loading continues the SAME session (lib/rag/chat.ts's chatStream resolves
 * sessionId exactly this way) instead of silently starting a new one.
 *
 * Deliberately capped rather than returning the full transcript: an
 * active student's session can run to hundreds of turns, and the chat only
 * needs enough of the tail to pick back up where they left off — not the
 * full history weighing down every page load.
 */
const HISTORY_DISPLAY_LIMIT = 50

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(req.url)
    const courseCode = searchParams.get("courseCode") ?? undefined
    const courseId = searchParams.get("courseId") ?? undefined

    const course = courseId
      ? await prisma.course.findUnique({ where: { id: courseId } })
      : courseCode
        ? await prisma.course.findUnique({ where: { courseCode } })
        : null

    if (!course) {
      return NextResponse.json({ error: "Unknown course" }, { status: 404 })
    }

    // Same "most recent session for this (user, course)" resolution as
    // lib/rag/chat.ts's chatStream uses when no sessionId is supplied — one
    // ongoing conversation per course is the model throughout this app.
    const chatSession = await prisma.chatSession.findFirst({
      where: { userId, courseId: course.id },
      orderBy: { updatedAt: "desc" },
    })

    if (!chatSession) {
      return NextResponse.json({ sessionId: null, messages: [] })
    }

    const rows = await prisma.chatMessage.findMany({
      where: { sessionId: chatSession.id },
      orderBy: { createdAt: "desc" },
      take: HISTORY_DISPLAY_LIMIT,
      select: { role: true, content: true },
    })

    return NextResponse.json({
      sessionId: chatSession.id,
      messages: rows.reverse(),
    })
  } catch (error) {
    console.error("[CRITICAL_ERROR] Route /api/chat/history failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה בטעינת היסטוריית השיחה." }, { status: 500 })
  }
}
