import type { FastifyRequest } from 'fastify';

export type AuthUserRole = 'USER' | 'ADMIN';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  pictureUrl: string | null;
  role: AuthUserRole;
}

export interface AuthContext {
  sessionId: string;
  csrfToken: string;
  csrfTokenHash: string;
  user: AuthUser;
}

export interface AuthRequest extends FastifyRequest {
  auth?: AuthContext;
}

export interface RequestMetadata {
  requestId: string;
  userAgent: string;
}

export interface AuthSessionResponse {
  user: AuthUser;
  csrfToken: string;
}

export interface NonceResponse {
  nonce: string;
}
