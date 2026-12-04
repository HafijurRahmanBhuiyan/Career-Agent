import type { GoogleClaims } from './google-claims';
import { GoogleClaimValidationError, assertValidGoogleClaims } from './google-claims';

const NOW = new Date('2026-12-03T12:00:00.000Z');

function buildClaims(overrides: Partial<GoogleClaims> = {}): GoogleClaims {
  return {
    sub: 'google-sub-123',
    email: 'user@gmail.com',
    emailVerified: true,
    name: 'Test User',
    picture: 'https://example.com/picture.png',
    nonce: 'issued-nonce',
    issuer: 'accounts.google.com',
    audience: 'career-agent-client-id',
    expiresAt: Math.floor(NOW.getTime() / 1000) + 600,
    ...overrides,
  };
}

describe('assertValidGoogleClaims', () => {
  const consume = jest.fn().mockResolvedValue(true);

  beforeEach(() => {
    consume.mockReset();
    consume.mockResolvedValue(true);
  });

  it('accepts a valid, unconsumed, issued nonce', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims(), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).resolves.toBeUndefined();

    expect(consume).toHaveBeenCalledWith('issued-nonce');
  });

  it('rejects an audience that does not match the client id', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims(), {
        expectedAudience: 'other-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('AUDIENCE_MISMATCH'));
  });

  it('rejects an issuer outside the Google accounts set', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims({ issuer: 'https://auth.example.com' }), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('ISSUER_MISMATCH'));
  });

  it('rejects an expired token', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims({ expiresAt: Math.floor(NOW.getTime() / 1000) - 60 }), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('TOKEN_EXPIRED'));
  });

  it('rejects an email that is not verified', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims({ emailVerified: false }), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('EMAIL_NOT_VERIFIED'));
  });

  it('rejects claims without a subject or email', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims({ sub: '', email: '' }), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('MISSING_CLAIMS'));
  });

  it('rejects a token without a nonce', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims({ nonce: '' }), {
        expectedAudience: 'career-agent-client-id',
        nonce: '',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('NONCE_MISSING'));
  });

  it('rejects a nonce that was not issued by the server', async () => {
    await expect(
      assertValidGoogleClaims(buildClaims(), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'not-issued',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('NONCE_INVALID'));
  });

  it('rejects a reused nonce', async () => {
    consume.mockResolvedValue(false);

    await expect(
      assertValidGoogleClaims(buildClaims(), {
        expectedAudience: 'career-agent-client-id',
        nonce: 'issued-nonce',
        consumeNonce: consume,
        now: NOW,
      }),
    ).rejects.toThrow(new GoogleClaimValidationError('NONCE_INVALID'));
  });
});
