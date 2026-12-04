import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SESSION_TOKEN_BYTES } from './auth.constants';

const HASH_PATTERN = /^[0-9a-f]{64}$/;

export function generateOpaqueToken(bytes = SESSION_TOKEN_BYTES): string {
  return randomBytes(bytes).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function safeEqualHashes(left: string, right: string): boolean {
  if (!HASH_PATTERN.test(left) || !HASH_PATTERN.test(right)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

// The raw CSRF token is never stored. It is derived from the random session
// token so /auth/me can return it while only its SHA-256 hash is persisted.
export function deriveCsrfToken(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('career-agent:csrf:v1').digest('base64url');
}

export function truncateUserAgent(userAgent: string | undefined): string {
  return (userAgent ?? '').slice(0, 255);
}
