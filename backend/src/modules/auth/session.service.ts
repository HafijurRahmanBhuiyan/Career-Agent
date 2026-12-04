import { Injectable } from '@nestjs/common';
import { AuditAction, UserStatus } from '../../generated/prisma/client';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from './audit.service';
import { SESSION_LAST_SEEN_UPDATE_MS } from './auth.constants';
import type { AuthContext, AuthUser, RequestMetadata } from './auth.types';
import { deriveCsrfToken, generateOpaqueToken, hashToken, truncateUserAgent } from './tokens';

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {}

  async createForUser(
    userId: string,
    metadata: RequestMetadata,
  ): Promise<{ token: string; csrfToken: string }> {
    const token = generateOpaqueToken();
    const csrfToken = deriveCsrfToken(token);
    const now = new Date();
    const expiresAt = addDays(now, this.config.sessionAbsoluteTtlDays);

    await this.prisma.session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        csrfTokenHash: hashToken(csrfToken),
        lastSeenAt: now,
        expiresAt,
        userAgent: truncateUserAgent(metadata.userAgent),
      },
    });

    await this.prisma.session.deleteMany({
      where: {
        userId,
        OR: [{ revokedAt: { not: null } }, { expiresAt: { lte: now } }],
      },
    });

    const activeSessions = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    if (activeSessions.length > this.config.maxSessionsPerUser) {
      const excess = activeSessions.length - this.config.maxSessionsPerUser;
      const toRevoke = activeSessions.slice(0, excess);

      await this.prisma.session.updateMany({
        where: { id: { in: toRevoke.map((staleSession) => staleSession.id) } },
        data: { revokedAt: now },
      });

      await this.audit.record({
        userId,
        action: AuditAction.SESSION_LIMIT_REVOKED,
        reason: 'MAX_SESSIONS_PER_USER',
        requestId: metadata.requestId,
        userAgent: metadata.userAgent,
      });
    }

    return { token, csrfToken };
  }

  async getContext(token: string): Promise<AuthContext | null> {
    if (token.length === 0) {
      return null;
    }

    const now = new Date();
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });

    if (session === null || session.revokedAt !== null || session.expiresAt <= now) {
      return null;
    }

    const idleDeadline = new Date(
      session.lastSeenAt.getTime() + this.config.sessionIdleTtlDays * 24 * 60 * 60 * 1000,
    );
    if (now >= idleDeadline) {
      return null;
    }

    if (session.user.status !== UserStatus.ACTIVE) {
      return null;
    }

    const lastSeenThreshold = new Date(now.getTime() - SESSION_LAST_SEEN_UPDATE_MS);
    if (session.lastSeenAt < lastSeenThreshold) {
      await this.prisma.session.updateMany({
        where: {
          id: session.id,
          lastSeenAt: { lt: lastSeenThreshold },
        },
        data: { lastSeenAt: now },
      });
    }

    const user: AuthUser = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      pictureUrl: session.user.pictureUrl,
      role: session.user.role,
    };

    return {
      sessionId: session.id,
      csrfToken: deriveCsrfToken(token),
      csrfTokenHash: session.csrfTokenHash,
      user,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
