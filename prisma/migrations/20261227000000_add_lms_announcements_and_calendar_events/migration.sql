-- Hand-written, not `prisma migrate dev --create-only`: that command's
-- drift-diff against the live DB reported "[*] Changed the `vector`
-- extension" (pg_extension.extversion drifted from what migration history
-- expected, most likely a Neon-managed extension auto-upgrade — confirmed
-- harmless: HNSW index, chunk counts and the vector extension itself are
-- all intact) and its only offered remedy is `prisma migrate reset`, which
-- would drop this shared production database. Applied instead via
-- `prisma db execute` and recorded with `prisma migrate resolve --applied`
-- (see CLAUDE.md's documented db-execute fallback for schema changes).

-- CreateTable
CREATE TABLE "course_announcements" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "postedAt" TIMESTAMP(3),
    "sourceUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lms_calendar_events" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "eventType" TEXT NOT NULL DEFAULT 'other',
    "eventDate" TIMESTAMP(3) NOT NULL,
    "sourceUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lms_calendar_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_announcements_courseId_idx" ON "course_announcements"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "course_announcements_courseId_title_postedAt_key" ON "course_announcements"("courseId", "title", "postedAt");

-- CreateIndex
CREATE INDEX "lms_calendar_events_courseId_idx" ON "lms_calendar_events"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "lms_calendar_events_courseId_title_eventDate_key" ON "lms_calendar_events"("courseId", "title", "eventDate");

-- AddForeignKey
ALTER TABLE "course_announcements" ADD CONSTRAINT "course_announcements_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_calendar_events" ADD CONSTRAINT "lms_calendar_events_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
