import { Injectable } from '@nestjs/common';
import { AuditAction } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { safeFetch, readJsonLimited } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { AuditService } from '../auth/audit.service';
import type { RequestMetadata } from '../auth/auth.types';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { AiService } from '../ai/ai.service';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { OAuthFlashService } from '../integrations/oauth-flash.service';
import { OAuthStateService } from '../integrations/oauth-state.service';
import { TaskQueueService } from '../repo-analysis/task-queue';
import { GMAIL_QUEUE, gmailJobData } from './gmail.queue';
import {
  buildGoogleAuthorizeUrl,
  GMAIL_SCOPES,
  gmailHasReadonlyScope,
  googleIssuerMatches,
  parseGrantedScopes,
  type GmailCallbackQuery,
} from './gmail.helpers';
import { GmailTokenService } from './gmail-token.service';

const callbackCodes = new Set([
  'access_denied',
  'invalid_state',
  'exchange_failed',
  'scope_missing',
  'no_refresh_token',
  'account_in_use',
  'issuer_mismatch',
  'upstream_unavailable',
  'connected',
]);
const apiError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

@Injectable()
export class GmailService {
  constructor(
    private readonly config: AppConfigService,
    private readonly state: OAuthStateService,
    private readonly flash: OAuthFlashService,
    private readonly connections: OAuthConnectionService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly limiter: FixedWindowLimiter,
    private readonly queue: TaskQueueService,
    private readonly redis: RedisService,
    private readonly tokens: GmailTokenService,
  ) {}

  get webOrigin() {
    return this.config.webOrigin;
  }
  configured() {
    return Boolean(this.config.gmailClientId && this.config.gmailClientSecret);
  }

  async status(userId: string) {
    const [connection, flash, state] = await Promise.all([
      this.connections.findGmail(userId),
      this.flash.consumeGmail(userId).catch(() => null),
      this.prisma.emailSyncState
        .findFirst({
          where: { userId },
          select: {
            lastSyncedAt: true,
            lastErrorCode: true,
            lastAdded: true,
            lastFailed: true,
            lastSkipped: true,
          },
        })
        .catch(() => null),
    ]);
    return {
      configured: this.configured(),
      connected: connection?.status === 'ACTIVE',
      status: connection?.status ?? null,
      account: connection
        ? { email: connection.providerLogin, connectedAt: connection.createdAt.toISOString() }
        : null,
      lastSyncedAt: state?.lastSyncedAt?.toISOString() ?? null,
      lastErrorCode: state?.lastErrorCode ?? null,
      lastSync:
        state &&
        (state.lastAdded !== null || state.lastFailed !== null || state.lastSkipped !== null)
          ? {
              at: state.lastSyncedAt?.toISOString() ?? null,
              added: state.lastAdded ?? 0,
              failed: state.lastFailed ?? 0,
              skipped: state.lastSkipped ?? 0,
            }
          : null,
      flash,
    };
  }

  async connect(userId: string, acknowledgeAiProcessing: boolean) {
    if (!acknowledgeAiProcessing)
      throw apiError(
        400,
        ApiErrorCode.VALIDATION_ERROR,
        'AI processing acknowledgment is required',
      );
    if (!this.configured())
      throw apiError(
        422,
        ApiErrorCode.INTEGRATION_NOT_CONFIGURED,
        'Gmail integration is not configured',
      );
    const created = await this.state.create(
      userId,
      'GMAIL',
      this.config.oauthStateTtlSeconds,
      true,
      { acknowledgeAiProcessing: true },
    );
    const authorizeUrl = buildGoogleAuthorizeUrl(this.config.googleOauthBaseUrl, {
      client_id: this.config.gmailClientId!,
      redirect_uri: `${this.config.webOrigin}/api/v1/integrations/gmail/callback`,
      response_type: 'code',
      scope: GMAIL_SCOPES.join(' '),
      state: created.state,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      code_challenge: created.codeChallenge!,
      code_challenge_method: 'S256',
    });
    return { authorizeUrl };
  }

  async callback(
    userId: string,
    query: GmailCallbackQuery,
    metadata: RequestMetadata,
  ): Promise<string> {
    let stateRecord;
    try {
      stateRecord = await this.state.consume(query.state);
    } catch {
      await this.setFlash(userId, 'error', 'exchange_failed');
      return 'exchange_failed';
    }
    if (!stateRecord || stateRecord.userId !== userId || stateRecord.provider !== 'GMAIL')
      return this.failure(userId, 'invalid_state');
    if (!stateRecord.acknowledgeAiProcessing) return this.failure(userId, 'invalid_state');
    if (query.iss && !googleIssuerMatches(query.iss))
      return this.failure(userId, 'issuer_mismatch');
    if (query.error)
      return this.failure(
        userId,
        query.error === 'access_denied' ? 'access_denied' : 'exchange_failed',
      );
    if (!query.code || !stateRecord.codeVerifier || !this.configured())
      return this.failure(userId, 'exchange_failed');
    try {
      const body = new URLSearchParams({
        code: query.code,
        client_id: this.config.gmailClientId!,
        client_secret: this.config.gmailClientSecret!,
        redirect_uri: `${this.config.webOrigin}/api/v1/integrations/gmail/callback`,
        grant_type: 'authorization_code',
        code_verifier: stateRecord.codeVerifier,
      });
      const tokenRes = await safeFetch(
        new URL('/token', this.config.googleTokenBaseUrl),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body,
        },
        8000,
      );
      const token = (await readJsonLimited(tokenRes, 64 * 1024).catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const accessToken = typeof token?.access_token === 'string' ? token.access_token : null;
      if (!tokenRes.ok || !token || !accessToken) return this.failure(userId, 'exchange_failed');
      const scopes = parseGrantedScopes(
        typeof token.scope === 'string' ? token.scope : (query.scope ?? ''),
      );
      if (!gmailHasReadonlyScope(scopes)) {
        await this.revoke(accessToken);
        return this.failure(userId, 'scope_missing');
      }
      const refreshToken =
        typeof token.refresh_token === 'string' && token.refresh_token ? token.refresh_token : null;
      if (!refreshToken) {
        await this.revoke(accessToken);
        return this.failure(userId, 'no_refresh_token');
      }
      const infoRes = await safeFetch(
        new URL('/v1/userinfo', this.config.googleUserinfoBaseUrl),
        { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
        8000,
      );
      const info = (await readJsonLimited(infoRes, 64 * 1024).catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const sub = typeof info?.sub === 'string' ? info.sub : '';
      const email = typeof info?.email === 'string' ? info.email : '';
      if (!infoRes.ok || !sub || !email) return this.failure(userId, 'exchange_failed');
      const existingOwner = await this.connections.findGmailAccount(sub);
      if (existingOwner && existingOwner.userId !== userId) {
        await this.revoke(accessToken);
        return this.failure(userId, 'account_in_use');
      }
      await this.connections.saveGmail(
        userId,
        { sub, email },
        scopes ?? [],
        {
          accessToken,
          refreshToken,
          expiresIn: typeof token.expires_in === 'number' ? token.expires_in : null,
          scope: typeof token.scope === 'string' ? token.scope : null,
        },
        new Date(),
      );
      await this.audit.record({
        userId,
        action: AuditAction.INTEGRATION_CONNECTED,
        reason: 'gmail_oauth',
        requestId: metadata.requestId,
        userAgent: metadata.userAgent,
        metadata: { provider: 'GMAIL' },
      });
      await this.setFlash(userId, 'success', 'connected');
      return 'connected';
    } catch {
      return this.failure(userId, 'exchange_failed');
    }
  }

  async disconnect(
    userId: string,
    deleteImportedEmails: boolean,
    metadata: RequestMetadata,
  ): Promise<void> {
    const conn = await this.connections.findGmail(userId);
    if (!conn || conn.status !== 'ACTIVE') return;
    // Revoke the long-lived refresh credential when available, falling back to the access token.
    try {
      const tokenEnc = conn.refreshTokenEnc ?? conn.accessTokenEnc;
      const token = this.connections.decryptToken({ userId: conn.userId, id: conn.id }, tokenEnc);
      await this.revoke(token);
    } catch {
      // ignore revoke failure
    }
    await this.prisma.$transaction(async (tx) => {
      if (deleteImportedEmails)
        await tx.emailMessage.deleteMany({ where: { userId, connectionId: conn.id } });
      await tx.emailSyncState.deleteMany({ where: { connectionId: conn.id, userId } });
      if (deleteImportedEmails) {
        await tx.oAuthConnection.deleteMany({ where: { id: conn.id, userId, provider: 'GMAIL' } });
      } else {
        // EmailMessage requires its owning connection. Keep a credential-free tombstone so
        // imported local copies survive disconnect without leaving usable OAuth credentials.
        await tx.oAuthConnection.updateMany({
          where: { id: conn.id, userId, provider: 'GMAIL' },
          data: { status: 'NEEDS_REAUTH', accessTokenEnc: 'revoked', refreshTokenEnc: null },
        });
      }
    });
    await this.redis.delete(`gmail:seen:${conn.id}`).catch(() => undefined);
    await this.audit
      .record({
        userId,
        action: AuditAction.INTEGRATION_DISCONNECTED,
        reason: 'gmail_disconnect',
        requestId: metadata.requestId,
        userAgent: metadata.userAgent,
        metadata: { provider: 'GMAIL', deleteImportedEmails },
      })
      .catch(() => undefined);
  }

  async startSync(userId: string): Promise<{ task: { id: string; status: string } }> {
    const connection = await this.connections.findGmail(userId);
    if (!connection)
      throw apiError(409, ApiErrorCode.INTEGRATION_NOT_CONNECTED, 'Connect Gmail first');
    if (connection.status !== 'ACTIVE')
      throw apiError(
        409,
        ApiErrorCode.INTEGRATION_REAUTH_REQUIRED,
        'Gmail access expired. Reconnect.',
      );
    if (!(await this.ai.hasUsableProvider(userId)))
      throw apiError(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Configure an AI provider first');
    this.limiter.consume(`gmail-sync:${userId}`, this.config.gmailSyncsPerMinute, 60_000, () => {
      throw apiError(429, ApiErrorCode.RATE_LIMITED, 'Too many Gmail sync requests');
    });
    const existing = await this.prisma.taskRun.findFirst({
      where: { userId, type: 'GMAIL_SYNC', status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });
    if (existing) return { task: { id: existing.id, status: existing.status } };
    const task = await this.prisma.taskRun.create({
      data: {
        userId,
        type: 'GMAIL_SYNC',
        status: 'QUEUED',
        progress: 0,
        refId: connection.id,
        attempts: 0,
      },
      select: { id: true, status: true },
    });
    try {
      await this.queue.enqueueTo(GMAIL_QUEUE, task.id, gmailJobData(task.id), {
        jobId: task.id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 200 },
        removeOnFail: { age: 24 * 3600 },
      });
    } catch {
      await this.prisma.taskRun
        .deleteMany({ where: { id: task.id, userId } })
        .catch(() => undefined);
      throw apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'Gmail sync queue is unavailable');
    }
    return { task };
  }

  async setFlash(userId: string, type: 'success' | 'error', code: string): Promise<void> {
    const safe = code === 'connected' || callbackCodes.has(code) ? code : 'exchange_failed';
    try {
      await this.flash.setGmail(userId, { type, code: safe });
    } catch {
      // ignore revoke failure
    }
  }
  private async failure(userId: string, code: string) {
    await this.setFlash(userId, 'error', code);
    return code;
  }
  private async revoke(token: string | null) {
    if (!token) return;
    try {
      await safeFetch(
        new URL(`/revoke?token=${encodeURIComponent(token)}`, this.config.googleTokenBaseUrl),
        { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } },
        5000,
      );
    } catch {
      // ignore revoke failure
    }
  }
}
