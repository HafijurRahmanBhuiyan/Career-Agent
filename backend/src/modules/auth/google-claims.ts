export const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

export interface GoogleClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string;
  nonce: string;
  issuer: string;
  audience: string | string[];
  expiresAt: number;
}

export type GoogleClaimFailureReason =
  | 'INVALID_CLAIMS'
  | 'ISSUER_MISMATCH'
  | 'AUDIENCE_MISMATCH'
  | 'TOKEN_EXPIRED'
  | 'EMAIL_NOT_VERIFIED'
  | 'MISSING_CLAIMS'
  | 'NONCE_MISSING'
  | 'NONCE_INVALID';

export class GoogleClaimValidationError extends Error {
  readonly reason: GoogleClaimFailureReason;

  constructor(reason: GoogleClaimFailureReason) {
    super(reason);
    this.name = 'GoogleClaimValidationError';
    this.reason = reason;
  }
}

export interface ValidateGoogleClaimsOptions {
  expectedAudience: string;
  nonce: string;
  consumeNonce: (nonce: string) => Promise<boolean> | boolean;
  now?: Date;
}

function fail(reason: GoogleClaimFailureReason): never {
  throw new GoogleClaimValidationError(reason);
}

export async function assertValidGoogleClaims(
  claims: GoogleClaims,
  options: ValidateGoogleClaimsOptions,
): Promise<void> {
  if (claims === null || typeof claims !== 'object') {
    fail('INVALID_CLAIMS');
  }

  if (!GOOGLE_ISSUERS.has(claims.issuer)) {
    fail('ISSUER_MISMATCH');
  }

  const audiences = Array.isArray(claims.audience) ? claims.audience : [claims.audience];
  if (!audiences.includes(options.expectedAudience)) {
    fail('AUDIENCE_MISMATCH');
  }

  const now = options.now ?? new Date();
  if (!Number.isFinite(claims.expiresAt) || claims.expiresAt * 1000 <= now.getTime()) {
    fail('TOKEN_EXPIRED');
  }

  if (claims.emailVerified !== true) {
    fail('EMAIL_NOT_VERIFIED');
  }

  if (claims.sub.trim().length === 0 || claims.email.trim().length === 0) {
    fail('MISSING_CLAIMS');
  }

  const nonce = claims.nonce.trim();
  if (nonce.length === 0) {
    fail('NONCE_MISSING');
  }

  if (nonce !== options.nonce) {
    fail('NONCE_INVALID');
  }

  if (!(await options.consumeNonce(nonce))) {
    fail('NONCE_INVALID');
  }
}
