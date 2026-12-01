import OpenAI from "openai"
import Anthropic from "@anthropic-ai/sdk"
import { GoogleGenAI } from "@google/genai"
import { toSql } from "pgvector"

/**
 * Shared clients and constants for the RAG pipeline.
 *
 * Architecture (decoupled):
 *   - PostgreSQL/Neon (via Prisma) owns relational data: Users, Courses,
 *     Documents, ChatSession/ChatMessage history — AND the chunk embeddings
 *     themselves, via the pgvector extension (see DocumentChunk in
 *     prisma/schema.prisma, and lib/rag/ingest.ts / lib/rag/chat.ts for the
 *     raw SQL insert/query, since Prisma Client can't touch an
 *     Unsupported("vector(1536)") column directly).
 *
 * Clients are created lazily (on first use) so that importing this module
 * never throws when env vars are absent — important for `next build`, which
 * imports modules without runtime secrets.
 */

/** OpenAI embedding model. text-embedding-3-small returns 1536-dim vectors. */
export const EMBEDDING_MODEL = "text-embedding-3-small"
export const EMBEDDING_DIMENSIONS = 1536

/**
 * OpenAI speech-to-text model for lecture recording ingestion (see
 * lib/rag/transcribe.ts). Reuses the OpenAI client already wired in for
 * embeddings — no new vendor needed.
 */
export const TRANSCRIPTION_MODEL = "gpt-4o-transcribe"

/**
 * Anthropic chat model. claude-sonnet-5-5 is the current Sonnet generation
 * (upgraded from claude-sonnet-4-6, 2026-12) — fast enough for an
 * interactive tutor while following the system prompt closely.
 */
export const CHAT_MODEL = "claude-sonnet-5-5"

/**
 * Escalation model for the "hard" path (see classifyComplexity in
 * lib/rag/chat.ts): adaptive thinking + code execution already buy most of
 * the accuracy improvement on hard math/EE/CS problems, but Opus is a
 * materially stronger reasoner than Sonnet on the genuinely hardest
 * problems. Only ever used on the low-volume hard path, so the extra cost
 * is bounded to exactly the turns that need it. claude-opus-5-5 is the
 * current Opus generation (upgraded from claude-opus-4-6, 2026-12) — on
 * this model thinking can't be disabled and the default effort is
 * "medium" (one step below the old Opus's "high"), so the hard-route call
 * now sets effort explicitly rather than relying on the default.
 */
export const HARD_CHAT_MODEL = "claude-opus-5-5"

/**
 * OpenAI's flagship chat model (GPT-6.2 Astra) — used for the "detailed
 * explanation" route and as the manual "OpenAI" pick (see lib/llm/route.ts).
 * Unlike Claude/Gemini, OpenAI's chat models aren't tuned toward brevity —
 * genuinely useful when a student explicitly wants a long, example-heavy
 * explanation rather than the tutor's usual well-structured-but-concise
 * answer. Not used for embeddings (see EMBEDDING_MODEL above) or any
 * cost-sensitive/high-volume path.
 */
export const OPENAI_CHAT_MODEL = "gpt-6.2-astra"

let _openai: OpenAI | null = null
export function getOpenAI(): OpenAI {
  if (!_openai) {
    const apiKey = process.env.OPENAI_API_KEY
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set")
    _openai = new OpenAI({ apiKey })
  }
  return _openai
}

let _anthropic: Anthropic | null = null
export function getAnthropic(): Anthropic {
  if (!_anthropic) {
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set")
    _anthropic = new Anthropic({ apiKey })
  }
  return _anthropic
}

let _gemini: GoogleGenAI | null = null
export function getGemini(): GoogleGenAI {
  if (!_gemini) {
    const apiKey = process.env.GEMINI_API_KEY
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set")
    _gemini = new GoogleGenAI({ apiKey })
  }
  return _gemini
}

/** Groq serves open-weight models through an OpenAI-compatible endpoint. */
let _groq: OpenAI | null = null
export function getGroq(): OpenAI {
  if (!_groq) {
    const apiKey = process.env.GROQ_API_KEY
    if (!apiKey) throw new Error("GROQ_API_KEY is not set")
    _groq = new OpenAI({ apiKey, baseURL: "https://api.groq.com/openai/v1" })
  }
  return _groq
}

/**
 * Google's most intelligent current model (upgraded from the "flash" tier
 * gemini-3.8-flash, 2026-12) — the visual route (images, handwritten math,
 * diagrams) and the manual "Gemini" pick both benefit from Google's
 * strongest reasoning, not just speed, so this is the top-tier model, not
 * a fast/cheap one. gemini-4-neon is the one-step-down fallback.
 */
export const GEMINI_VISUAL_MODEL = "gemini-4-carbon"
export const GEMINI_VISUAL_FALLBACK_MODEL = "gemini-4-neon"
export const GEMINI_VERIFIER_MODEL = "gemini-3.1-flash-lite"
export const GROQ_QUICK_MODEL = "openai/gpt-oss-120b"

/**
 * Format a raw embedding array as a Postgres `vector` literal for use in a
 * $queryRaw/$executeRaw parameter cast to `::vector` — e.g.
 * `sql\`... embedding <=> ${toVectorSql(v)}::vector ...\``. Tenant isolation
 * for every read/write is a plain `WHERE "userId" = ? AND "courseId" = ?` —
 * see retrieveContext() in chat.ts and ingestDocument() in ingest.ts.
 */
export function toVectorSql(embedding: number[]): string {
  return toSql(embedding) as string
}

/**
 * OpenAI (like Gemini — see lib/llm/stream.ts's openGeminiStream) returns
 * transient 429/503 errors under load. One retry after a short delay
 * recovers most of them. Used around embedding calls, which previously had
 * no retry at all — a single transient error failed the whole document.
 */
export async function withTransientRetry<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    const status = (error as { status?: number }).status
    const message = error instanceof Error ? error.message : String(error)
    const transient = status === 429 || status === 503 || /\b(429|503)\b/.test(message)
    if (!transient) throw error
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return call()
  }
}

// =====================================================
// Environment validation
// =====================================================

/**
 * Return the value of a required environment variable, or throw a clear,
 * catchable error naming exactly which key is missing. Treats empty/whitespace
 * values as missing.
 */
export function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

/**
 * Validate every key needed for embedding + vector storage. DATABASE_URL is
 * already required for Prisma to function at all (see lib/prisma.ts), so the
 * only RAG-specific key left to check here is the embedding API key.
 */
export function assertEmbeddingEnv(): void {
  requireEnv("OPENAI_API_KEY")
}

/** Validate the key needed for the chat LLM (Anthropic Claude). */
export function assertLlmEnv(): void {
  requireEnv("ANTHROPIC_API_KEY")
}
