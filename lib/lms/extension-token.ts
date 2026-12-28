import { createHmac, timingSafeEqual } from "crypto"

/**
 * Signed, expiring credential for the Moodle browser extension. Stateless (no
 * DB table): `<userId>.<expiresAt>.<hmac>`. The user's passwordHash is part of
 * the signed data, so changing the password revokes every token issued before.
 */

export const EXTENSION_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000

function signature(userId: string, expiresAt: number, passwordHash: string | null, secret: string): string {
  // The prefix keeps this HMAC from ever being valid as any other signature
  // made with the same NEXTAUTH_SECRET (e.g. the admin cookie).
  return createHmac("sha256", secret)
    .update(`lms-extension:v1:${userId}:${expiresAt}:${passwordHash ?? ""}`)
    .digest("base64url")
}

export function createExtensionToken(
  user: { id: string; passwordHash: string | null },
  secret: string,
  now = Date.now()
): string {
  const expiresAt = now + EXTENSION_TOKEN_TTL_MS
  return `${user.id}.${expiresAt}.${signature(user.id, expiresAt, user.passwordHash, secret)}`
}

/** Splits a token and rejects malformed or expired ones. Does NOT prove it is genuine. */
export function parseExtensionToken(token: string, now = Date.now()) {
  const parts = token.split(".")
  if (parts.length !== 3) return null
  const [userId, expires, sig] = parts
  const expiresAt = Number(expires)
  if (!userId || !sig || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null
  return { userId, expiresAt, sig }
}

export function isValidExtensionSignature(
  parsed: { userId: string; expiresAt: number; sig: string },
  passwordHash: string | null,
  secret: string
): boolean {
  const expected = Buffer.from(signature(parsed.userId, parsed.expiresAt, passwordHash, secret))
  const actual = Buffer.from(parsed.sig)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
