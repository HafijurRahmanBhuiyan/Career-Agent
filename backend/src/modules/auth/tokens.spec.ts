import { createHash } from 'node:crypto';
import {
  deriveCsrfToken,
  generateOpaqueToken,
  hashToken,
  safeEqualHashes,
  truncateUserAgent,
} from './tokens';

describe('auth token helpers', () => {
  it('generates opaque base64url session tokens', () => {
    const token = generateOpaqueToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateOpaqueToken(32)).toHaveLength(43);
  });

  it('hashes tokens with sha256 hex digests', () => {
    expect(hashToken('session-token')).toBe(
      createHash('sha256').update('session-token').digest('hex'),
    );
  });

  it('compares token hashes with a constant-time check', () => {
    expect(safeEqualHashes(hashToken('same'), hashToken('same'))).toBe(true);
    expect(safeEqualHashes(hashToken('same'), hashToken('other'))).toBe(false);
    expect(safeEqualHashes('not-a-hash', hashToken('same'))).toBe(false);
  });

  it('derives a stable, session-scoped CSRF token', () => {
    expect(deriveCsrfToken('session-token')).toBe(deriveCsrfToken('session-token'));
    expect(deriveCsrfToken('session-token')).not.toBe(deriveCsrfToken('session-token-2'));
  });

  it('truncates user agents to 255 characters', () => {
    expect(truncateUserAgent('a'.repeat(300))).toHaveLength(255);
    expect(truncateUserAgent('short')).toBe('short');
    expect(truncateUserAgent(undefined)).toBe('');
  });
});
