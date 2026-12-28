import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { getAuthSecret } from "@/lib/lms/extension-auth"
import { createExtensionToken } from "@/lib/lms/extension-token"

/**
 * Hands the signed-in student a token for the Moodle extension. Session-cookie
 * auth only, and deliberately no CORS headers: just our own pages (and the
 * extension's content script running on them, see site-sync.js) can read it.
 */

export const runtime = "nodejs"

export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    })
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    return NextResponse.json(
      { token: createExtensionToken(user, getAuthSecret()) },
      { headers: { "Cache-Control": "no-store" } }
    )
  } catch (error) {
    console.error("[lms/extension-token] failed:", error)
    return NextResponse.json({ error: "אירעה שגיאה. נסה שוב מאוחר יותר." }, { status: 500 })
  }
}
