-- Hand-written, not `prisma migrate dev --create-only`: the same pre-existing
-- `vector` extension drift documented in 20261227000000's migration.sql
-- blocks the normal diff again. Applied via `prisma db execute` and recorded
-- with `prisma migrate resolve --applied` (see CLAUDE.md's documented
-- db-execute fallback for schema changes).

-- AlterTable
ALTER TABLE "documents" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'upload';
