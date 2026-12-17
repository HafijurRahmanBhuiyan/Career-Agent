import { Injectable } from '@nestjs/common';
import { AuditAction } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { safeFetch, readJsonLimited } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { AuditService } from '../auth/audit.service';
import type { RequestMetadata } from '../auth/auth.types';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { OAuthFlashService } from '../integrations/oauth-flash.service';
import { OAuthStateService } from '../integrations/oauth-state.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  buildLinkedinAuthorizeUrl,
  linkedinIssuerMatches,
  linkedinScopesAreAllowed,
  parseLinkedinScopes,
  type LinkedInCallbackQuery,
} from './linkedin.helpers';

const callbackCodes = new Set([
  'access_denied',
  'invalid_state',
  'exchange_failed',
  'account_in_use',
  'issuer_mismatch',
  'scope_missing',
]);
const apiError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

@Injectable()
export class LinkedInIntegrationService {
  constructor(
    private readonly config: AppConfigService,
    private readonly state: OAuthStateService,
    private readonly flash: OAuthFlashService,
    private readonly connections: OAuthConnectionService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  get webOrigin(): string {
    return this.config.webOrigin;
  }
  configured(): boolean {
    return Boolean(this.config.linkedinClientId && this.config.linkedinClientSecret);
  }

  async status(userId: string) {
    const [connection, flash] = await Promise.all([
      this.connections.findLinkedin(userId),
      this.flash.consumeLinkedin(userId).catch(() => null),
    ]);
    return {
      configured: this.configured(),
      connected: connection !== null,
      status: connection?.status ?? null,
      account: connection
        ? {
            name: connection.providerLogin,
            avatarUrl: connection.avatarUrl,
            connectedAt: connection.createdAt.toISOString(),
          }
        : null,
      flash,
    };
  }

  async connect(userId: string) {
    if (!this.configured())
      throw apiError(
        422,
        ApiErrorCode.INTEGRATION_NOT_CONFIGURED,
        'LinkedIn integration is not configured',
      );
    const created = await this.state.create(
      userId,
      'LINKEDIN',
      this.config.oauthStateTtlSeconds,
      false,
    );
    return {
      authorizeUrl: buildLinkedinAuthorizeUrl(
        this.config.linkedinOauthBaseUrl,
        this.config.linkedinClientId!,
        `${this.config.webOrigin}/api/v1/integrations/linkedin/callback`,
        created.state,
      ),
    };
  }

  async callback(
    userId: string,
    query: LinkedInCallbackQuery,
    metadata: RequestMetadata,
  ): Promise<string> {
    let stateRecord;
    try {
      stateRecord = await this.state.consume(query.state);
    } catch {
      await this.setFlash(userId, 'error', 'exchange_failed');
      return 'exchange_failed';
    }
    if (!stateRecord || stateRecord.userId !== userId || stateRecord.provider !== 'LINKEDIN')
      return this.failure(userId, 'invalid_state');
    if (query.iss && !linkedinIssuerMatches(query.iss))
      return this.failure(userId, 'issuer_mismatch');
    if (query.error)
      return this.failure(
        userId,
        query.error === 'access_denied' ? 'access_denied' : 'exchange_failed',
      );
    if (!query.code || !this.configured()) return this.failure(userId, 'exchange_failed');
    try {
      const response = await this.fetch(
        new URL('/oauth/v2/accessToken', this.config.linkedinOauthBaseUrl),
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: query.code,
            client_id: this.config.linkedinClientId!,
            client_secret: this.config.linkedinClientSecret!,
            redirect_uri: `${this.config.webOrigin}/api/v1/integrations/linkedin/callback`,
          }),
        },
      );
      if (!response.ok) return this.failure(userId, 'exchange_failed');
      const token = await readJsonLimited(response, 64 * 1024);
      if (
        !this.isRecord(token) ||
        typeof token.access_token !== 'string' ||
        !token.access_token ||
        token.access_token.length > 4096 ||
        typeof token.expires_in !== 'number' ||
        !Number.isFinite(token.expires_in) ||
        token.expires_in <= 0
      )
        return this.failure(userId, 'exchange_failed');
      const scopes = parseLinkedinScopes(token.scope);
      if (!linkedinScopesAreAllowed(scopes)) return this.failure(userId, 'scope_missing');
      const infoResponse = await this.fetch(
        new URL('/v2/userinfo', this.config.linkedinApiBaseUrl),
        { headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' } },
      );
      if (!infoResponse.ok) return this.failure(userId, 'exchange_failed');
      const info = await readJsonLimited(infoResponse, 64 * 1024);
      if (
        !this.isRecord(info) ||
        typeof info.sub !== 'string' ||
        !info.sub ||
        info.sub.length > 100 ||
        typeof info.name !== 'string' ||
        !info.name.trim()
      )
        return this.failure(userId, 'exchange_failed');
      let picture: string | null = null;
      if (typeof info.picture === 'string') {
        try {
          const url = new URL(info.picture);
          if (
            url.protocol === 'https:' &&
            !url.username &&
            !url.password &&
            url.toString().length <= 500
          )
            picture = url.toString();
        } catch {
          /* invalid picture omitted */
        }
      }
      const existingOwner = await this.connections.findLinkedinAccount(info.sub);
      if (existingOwner && existingOwner.userId !== userId)
        return this.failure(userId, 'account_in_use');
      try {
        await this.connections.saveLinkedin(
          userId,
          { sub: info.sub, name: info.name.trim(), picture },
          scopes!,
          token.access_token,
          token.expires_in,
        );
      } catch (error) {
        if (this.connections.isUniqueAccountConflict(error))
          return this.failure(userId, 'account_in_use');
        throw error;
      }
      await this.audit.record({
        userId,
        action: AuditAction.INTEGRATION_CONNECTED,
        reason: 'linkedin_oauth',
        requestId: metadata.requestId,
        userAgent: metadata.userAgent,
        metadata: { provider: 'LINKEDIN' },
      });
      await this.setFlash(userId, 'success', 'connected');
      return 'connected';
    } catch {
      return this.failure(userId, 'exchange_failed');
    }
  }

  async disconnect(userId: string, metadata: RequestMetadata): Promise<void> {
    const deleted = await this.connections.deleteLinkedin(userId);
    if (!deleted) return;
    await this.audit.record({
      userId,
      action: AuditAction.INTEGRATION_DISCONNECTED,
      reason: 'linkedin_oauth',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
      metadata: { provider: 'LINKEDIN' },
    });
  }

  async setFlash(userId: string, type: 'success' | 'error', code: string): Promise<void> {
    const safeCode = code === 'connected' || callbackCodes.has(code) ? code : 'exchange_failed';
    try {
      await this.flash.setLinkedin(userId, { type, code: safeCode });
    } catch {
      /* fixed redirect does not depend on Redis */
    }
  }

  private async failure(userId: string, code: string): Promise<string> {
    await this.setFlash(userId, 'error', code);
    return code;
  }
  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
  private fetch(url: URL, init: RequestInit): Promise<Response> {
    return safeFetch(url, init, 8000);
  }
}
