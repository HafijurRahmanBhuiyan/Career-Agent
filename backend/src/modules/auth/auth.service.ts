import { Inject, Injectable } from '@nestjs/common';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { AuditAction, UserStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from './audit.service';
import { SIGN_IN_FAILED_MESSAGE } from './auth.constants';
import type { AuthContext, AuthUser, RequestMetadata } from './auth.types';
import {
  assertValidGoogleClaims,
  GoogleClaimValidationError,
  type GoogleClaimFailureReason,
  type GoogleClaims,
} from './google-claims';
import { GOOGLE_TOKEN_VERIFIER, type GoogleTokenVerifier } from './google-token-verifier';
import { NonceService } from './nonce.service';
import { SessionService } from './session.service';

export interface SignInResult {
  user: AuthUser;
  csrfToken: string;
  sessionToken: string;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(GOOGLE_TOKEN_VERIFIER)
    private readonly verifier: GoogleTokenVerifier,
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly nonces: NonceService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async signIn(credential: string, metadata: RequestMetadata): Promise<SignInResult> {
    let claims: GoogleClaims;

    try {
      claims = await this.verifier.verify(credential);
    } catch {
      await this.recordFailure(metadata, 'INVALID_CREDENTIAL');
      throw this.signInFailed();
    }

    try {
      await assertValidGoogleClaims(claims, {
        expectedAudience: this.config.googleClientId,
        nonce: claims.nonce,
        consumeNonce: (nonce) => this.nonces.consume(nonce, metadata.requestId),
      });
    } catch (error) {
      if (error instanceof ApiErrorException) {
        throw error;
      }

      const reason = error instanceof GoogleClaimValidationError ? error.reason : 'INVALID_CLAIMS';
      await this.recordFailure(metadata, reason);
      throw this.signInFailed();
    }

    const now = new Date();
    const email = claims.email.trim().toLowerCase();
    const googleSub = claims.sub.trim();
    const name = claims.name.trim() || email.split('@')[0] || 'Career Agent user';
    const pictureUrl = claims.picture.trim() || null;

    let user = await this.prisma.user.findUnique({ where: { googleSub } });

    if (user === null) {
      const emailOwner = await this.prisma.user.findUnique({ where: { email } });

      if (emailOwner !== null) {
        await this.audit.record({
          userId: emailOwner.id,
          action: AuditAction.ACCOUNT_CONFLICT,
          reason: 'EMAIL_ALREADY_LINKED',
          requestId: metadata.requestId,
          userAgent: metadata.userAgent,
        });
        throw this.signInFailed();
      }

      try {
        user = await this.prisma.user.create({
          data: {
            googleSub,
            email,
            emailVerified: true,
            name,
            pictureUrl,
            lastLoginAt: now,
          },
        });
      } catch (error) {
        if (this.isUniqueConstraintError(error)) {
          await this.audit.record({
            action: AuditAction.ACCOUNT_CONFLICT,
            reason: 'CONCURRENT_ACCOUNT_CONFLICT',
            requestId: metadata.requestId,
            userAgent: metadata.userAgent,
          });
          throw this.signInFailed();
        }
        throw error;
      }
    }

    if (user.status !== UserStatus.ACTIVE) {
      await this.recordFailure(metadata, 'USER_SUSPENDED', user.id);
      throw new ApiErrorException(403, ApiErrorCode.FORBIDDEN, SIGN_IN_FAILED_MESSAGE);
    }

    user = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        name,
        pictureUrl,
        emailVerified: true,
        lastLoginAt: now,
      },
    });

    const session = await this.sessions.createForUser(user.id, metadata);

    await this.audit.record({
      userId: user.id,
      action: AuditAction.LOGIN_SUCCESS,
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
    });

    return {
      user: this.toAuthUser(user),
      csrfToken: session.csrfToken,
      sessionToken: session.token,
    };
  }

  async logout(auth: AuthContext, metadata: RequestMetadata): Promise<void> {
    await this.sessions.revoke(auth.sessionId);
    await this.audit.record({
      userId: auth.user.id,
      action: AuditAction.LOGOUT,
      reason: 'USER_INITIATED',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
    });
  }

  private toAuthUser(user: {
    id: string;
    email: string;
    name: string;
    pictureUrl: string | null;
    role: 'USER' | 'ADMIN';
  }): AuthUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      pictureUrl: user.pictureUrl,
      role: user.role,
    };
  }

  private signInFailed(): ApiErrorException {
    return new ApiErrorException(401, ApiErrorCode.UNAUTHORIZED, SIGN_IN_FAILED_MESSAGE);
  }

  private async recordFailure(
    metadata: RequestMetadata,
    reason: GoogleClaimFailureReason | 'INVALID_CREDENTIAL' | 'USER_SUSPENDED',
    userId?: string,
  ): Promise<void> {
    await this.audit.record({
      userId: userId ?? null,
      action: AuditAction.LOGIN_FAILED,
      reason,
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
    });
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
