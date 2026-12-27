"use client"

import { useEffect, useState } from "react"
import { useSession } from "next-auth/react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Download, Copy, Check } from "lucide-react"
import { readJson } from "@/lib/http"

type Me = { username: string }

const STEPS = [
  "הורד את קובץ ההרחבה (הכפתור למעלה) וחלץ (Unzip) אותו לתיקייה כלשהי במחשב.",
  'בכרום: עבור אל chrome://extensions והפעל את "מצב מפתח" (Developer mode) בפינה העליונה.',
  'לחץ "טען תוסף לא ארוז" (Load unpacked) ובחר את התיקייה שחילצת.',
  'לחיצה על סמל הפאזל (🧩) בסרגל הכלים של כרום, ואז על "נעיצה" (📌) ליד "AI Student – סנכרון Moodle" — כך הוא יישאר גלוי תמיד ולא תצטרך לחפש אותו כל פעם מחדש.',
  "היכנס לעמוד של הקורס שלך ב-Moodle, ולחץ על סמל ההרחבה שנעצת.",
  'לחץ "סרוק את עמוד הקורס הפתוח", סמן אילו קבצים לסנכרן, ולחץ "סנכרן את הקבצים המסומנים".',
]

export default function MoodleSyncPage() {
  const { status } = useSession()
  const [me, setMe] = useState<Me | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (status !== "authenticated") return
    fetch("/api/me")
      .then(readJson<Me>)
      .then((data) => data && setMe(data))
  }, [status])

  const handleCopy = () => {
    if (!me?.username) return
    navigator.clipboard.writeText(me.username)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="relative z-10 min-h-screen text-[#f5f6f8] p-8" dir="rtl">
      <div className="max-w-3xl mx-auto space-y-8">
        <header className="border-b border-[#242b3a] pb-6">
          <h1 className="font-serif text-4xl gold-text">סנכרון קבצים מ-Moodle</h1>
          <p className="text-[#8b93a3] text-base mt-2">
            תוסף כרום קטן שסורק את עמוד הקורס שאתה פתוח בו ב-Moodle, ומעלה את הקבצים שתבחר ישירות
            לחשבון ה-AI Student שלך — בלי להקליד כלום פעמיים.
          </p>
        </header>

        <Card className="bg-[#12161f] border-[#242b3a] rounded-sm">
          <CardContent className="py-6 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <p className="text-[#f5f6f8] font-semibold mb-1">שלב 1 — הורדת התוסף</p>
              <p className="text-sm text-[#8b93a3]">
                גרסת פיתוח (עדיין לא בחנות התוספים של כרום) — ההתקנה דורשת כמה צעדים חד-פעמיים
                בלבד, בהמשך העמוד.
              </p>
            </div>
            <a href="/ai-student-moodle-sync.zip" download>
              <Button className="bg-[#ff7a3d] hover:bg-[#ffb066] text-[#12161f] font-semibold rounded-full inline-flex items-center gap-2 shrink-0">
                <Download size={18} />
                הורד את התוסף
              </Button>
            </a>
          </CardContent>
        </Card>

        <Card className="bg-[#12161f] border-[#242b3a] rounded-sm">
          <CardContent className="py-6">
            <p className="text-[#f5f6f8] font-semibold mb-3">שלב 2 — התקנה וסנכרון ({STEPS.length} צעדים, פעם אחת בלבד)</p>
            <ol className="space-y-3">
              {STEPS.map((step, i) => (
                <li key={i} className="flex items-start gap-3 text-sm text-[#cdd2dc]">
                  <span className="shrink-0 w-5 h-5 rounded-full bg-[#ff7a3d] text-[#12161f] text-xs font-bold flex items-center justify-center mt-0.5">
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>

        <Card className="bg-[#12161f] border-[#242b3a] rounded-sm">
          <CardContent className="py-6">
            <p className="text-[#f5f6f8] font-semibold mb-2">שם המשתמש שלך</p>
            <p className="text-sm text-[#8b93a3] mb-3">
              התוסף ממלא את זה לבד אוטומטית כל עוד אתה מחובר כאן באתר — אבל אם יתבקש ממך להקליד
              אותו ידנית, זה הוא:
            </p>
            {me?.username ? (
              <div className="flex items-center gap-2">
                <code className="bg-[#0d0f13] border border-[#242b3a] rounded-sm px-3 py-2 text-[#ffb066] text-sm font-mono">
                  {me.username}
                </code>
                <Button
                  onClick={handleCopy}
                  variant="outline"
                  size="sm"
                  className="bg-transparent border-[#242b3a] text-[#8b93a3] hover:text-[#ffb066] hover:border-[#ff7a3d]/50 rounded-sm"
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-[#8b93a3]">טוען...</p>
            )}
          </CardContent>
        </Card>

        <p className="text-xs text-[#8b93a3]">
          נתמך כרגע: Moodle של האוניברסיטה העברית (moodle.huji.ac.il). הקבצים מסונכרנים תמיד
          לחשבון שלך בלבד, ואינם גלויים לסטודנטים אחרים — גם אם הם מסנכרנים מאותו קורס.
        </p>
      </div>
    </div>
  )
}
