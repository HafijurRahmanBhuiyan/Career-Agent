import { Injectable } from '@nestjs/common';
import { AuditAction } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { readJsonLimited, safeFetch, SafeHttpError } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { AuditService } from '../auth/audit.service';
import type { RequestMetadata } from '../auth/auth.types';
import { PrismaService } from '../../prisma/prisma.service';
import { OAuthConnectionService } from './oauth-connection.service';
import { OAuthFlashService } from './oauth-flash.service';
import type { OAuthFlash } from './oauth-flash.service';
import { OAuthStateService } from './oauth-state.service';
import type { GithubRepoItem } from './github.types';
import {
  buildGithubAuthorizeUrl,
  githubIssuerMatches,
  githubHasNextPage,
  normalizeGithubRepo,
  normalizeSelectionIds,
  type GithubCallbackQuery,
  parseGithubScopes,
  scopesAreAllowed,
  toGithubRepoItem,
} from './github.helpers';

const GITHUB_API_VERSION = '2026-03-10';
const MAX_GITHUB_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_SELECTED_REPOS = 10;
const callbackFlashCodes = new Set([
  'access_denied',
  'invalid_state',
  'exchange_failed',
  'scope_too_broad',
  'account_in_use',
  'upstream_unavailable',
  'issuer_mismatch',
]);

function apiError(status: number, code: ApiErrorCode, message: string): ApiErrorException {
  return new ApiErrorException(status, code, message);
}
function notConfigured(): ApiErrorException {
  return apiError(
    422,
    ApiErrorCode.INTEGRATION_NOT_CONFIGURED,
    'GitHub integration is not configured',
  );
}
function upstreamUnavailable(): ApiErrorException {
  return apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'GitHub is temporarily unavailable');
}
function accountIdentity(
  value: unknown,
): { providerAccountId: string; login: string; avatarUrl: string | null } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = raw.id;
  if (
    (typeof id !== 'number' && typeof id !== 'string') ||
    (typeof id === 'number' && (!Number.isSafeInteger(id) || id <= 0)) ||
    (typeof id === 'string' && !/^\d{1,20}$/.test(id)) ||
    typeof raw.login !== 'string' ||
    !raw.login.trim()
  )
    return null;
  let avatarUrl: string | null = null;
  if (raw.avatar_url !== null && raw.avatar_url !== undefined) {
    try {
      if (typeof raw.avatar_url !== 'string') throw new Error();
      const candidate = new URL(raw.avatar_url);
      if (
        candidate.protocol === 'https:' &&
        !candidate.username &&
        !candidate.password &&
        candidate.toString().length <= 500
      )
        avatarUrl = candidate.toString();
    } catch {
      avatarUrl = null;
    }
  }
  return {
    providerAccountId: String(id),
    login: raw.login.trim().slice(0, 100),
    avatarUrl,
  };
}

@Injectable()
export class GithubService {
  constructor(
    private readonly config: AppConfigService,
    private readonly state: OAuthStateService,
    private readonly flash: OAuthFlashService,
    private readonly connections: OAuthConnectionService,
    private readonly prisma: PrismaService,
    private readonly limiter: FixedWindowLimiter,
    private readonly audit: AuditService,
  ) {}

  get webOrigin(): string {
    return this.config.webOrigin;
  }

  async status(userId: string) {
    const connection = await this.connections.findGithub(userId);
    let flash: OAuthFlash | null = null;
    try {
      flash = await this.flash.consumeGithub(userId);
    } catch {
      flash = null;
    }
    return {
      configured: this.isConfigured(),
      connected: connection !== null,
      status: connection?.status ?? null,
      account: connection
        ? {
            login: connection.providerLogin,
            avatarUrl: connection.avatarUrl,
            connectedAt: connection.createdAt.toISOString(),
          }
        : null,
      flash,
    };
  }

  async connect(userId: string): Promise<{ authorizeUrl: string }> {
    if (!this.isConfigured()) throw notConfigured();
    this.limiter.consume(
      `github-connect:${userId}`,
      this.config.githubRequestsPerMinute,
      60_000,
      () => {
        throw apiError(429, ApiErrorCode.RATE_LIMITED, 'Too many GitHub connection requests');
      },
    );
    let created: Awaited<ReturnType<OAuthStateService['create']>>;
    try {
      created = await this.state.create(userId, 'GITHUB', this.config.oauthStateTtlSeconds);
    } catch {
      throw upstreamUnavailable();
    }
    const redirectUri = `${this.config.webOrigin}/api/v1/integrations/github/callback`;
    return {
      authorizeUrl: buildGithubAuthorizeUrl(
        this.config.githubOauthBaseUrl,
        this.config.githubClientId!,
        redirectUri,
        created.state,
        created.codeChallenge!,
      ),
    };
  }

  async callback(
    userId: string,
    query: GithubCallbackQuery,
    metadata: RequestMetadata,
  ): Promise<string> {
    let stateRecord;
    try {
      stateRecord = query.state ? await this.state.consume(query.state) : null;
    } catch {
      await this.tryFlash(userId, { type: 'error', code: 'upstream_unavailable' });
      return 'upstream_unavailable';
    }
    if (!stateRecord || stateRecord.userId !== userId || stateRecord.provider !== 'GITHUB') {
      await this.tryFlash(userId, { type: 'error', code: 'invalid_state' });
      return 'invalid_state';
    }
    if (
      query.iss !== undefined &&
      !githubIssuerMatches(query.iss, this.config.githubOauthBaseUrl)
    ) {
      await this.tryFlash(userId, { type: 'error', code: 'issuer_mismatch' });
      return 'issuer_mismatch';
    }
    if (query.error) {
      await this.tryFlash(userId, {
        type: 'error',
        code: query.error === 'access_denied' ? 'access_denied' : 'exchange_failed',
      });
      return query.error === 'access_denied' ? 'access_denied' : 'exchange_failed';
    }
    if (!query.code || query.code.length > 2048 || !this.isConfigured()) {
      await this.tryFlash(userId, { type: 'error', code: 'exchange_failed' });
      return 'exchange_failed';
    }

    let accessToken = '';
    let connectionSaved = false;
    try {
      const tokenResponse = await this.exchangeCode(query.code, stateRecord.codeVerifier);
      accessToken = tokenResponse.accessToken;
      if (!tokenResponse.scopes || !scopesAreAllowed(tokenResponse.scopes)) {
        await this.revokeToken(accessToken);
        await this.tryFlash(userId, { type: 'error', code: 'scope_too_broad' });
        return 'scope_too_broad';
      }
      const account = await this.getGithubAccount(accessToken);
      if (!account) {
        await this.revokeToken(accessToken);
        await this.tryFlash(userId, { type: 'error', code: 'upstream_unavailable' });
        return 'upstream_unavailable';
      }
      const otherOwner = await this.connections.findGithubAccount(account.providerAccountId);
      if (otherOwner && otherOwner.userId !== userId) {
        await this.revokeToken(accessToken);
        await this.tryFlash(userId, { type: 'error', code: 'account_in_use' });
        return 'account_in_use';
      }
      try {
        await this.connections.saveGithub(userId, account, tokenResponse.scopes, {
          accessToken,
          refreshToken: tokenResponse.refreshToken,
          expiresIn: tokenResponse.expiresIn,
        });
        connectionSaved = true;
      } catch (error) {
        if (this.connections.isUniqueAccountConflict(error)) {
          await this.revokeToken(accessToken);
          await this.tryFlash(userId, { type: 'error', code: 'account_in_use' });
          return 'account_in_use';
        }
        throw error;
      }
      await this.audit.record({
        userId,
        action: AuditAction.INTEGRATION_CONNECTED,
        reason: 'github_oauth',
        requestId: metadata.requestId,
        userAgent: metadata.userAgent,
        metadata: { provider: 'GITHUB' },
      });
      await this.tryFlash(userId, { type: 'success', code: 'connected' });
      return 'connected';
    } catch {
      if (accessToken) await this.revokeToken(accessToken);
      if (connectionSaved) {
        try {
          await this.connections.deleteGithub(userId);
        } catch {
          // Do not expose callback details if cleanup cannot complete.
        }
      }
      await this.tryFlash(userId, { type: 'error', code: 'exchange_failed' });
      return 'exchange_failed';
    }
  }

  async callbackFailure(userId: string, code: 'invalid_state' | 'exchange_failed'): Promise<void> {
    await this.tryFlash(userId, { type: 'error', code });
  }

  async disconnect(userId: string, metadata: RequestMetadata): Promise<void> {
    const deleted = await this.connections.deleteGithub(userId);
    if (!deleted) return;
    if (deleted.accessToken) await this.revokeToken(deleted.accessToken);
    await this.audit.record({
      userId,
      action: AuditAction.INTEGRATION_DISCONNECTED,
      reason: 'github_oauth',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
      metadata: { provider: 'GITHUB' },
    });
  }

  async sync(userId: string): Promise<{ count: number; syncedAt: string }> {
    this.limiter.consume(
      `github-sync:${userId}`,
      this.config.githubRequestsPerMinute,
      60_000,
      () => {
        throw apiError(429, ApiErrorCode.RATE_LIMITED, 'Too many GitHub sync requests');
      },
    );
    const connection = await this.connections.findGithub(userId);
    if (!connection)
      throw apiError(409, ApiErrorCode.INTEGRATION_NOT_CONNECTED, 'GitHub is not connected');
    if (connection.status !== 'ACTIVE')
      throw apiError(409, ApiErrorCode.INTEGRATION_REAUTH_REQUIRED, 'Reconnect GitHub to continue');
    const accessToken = this.connections.accessToken(connection);
    const allRepos = new Map<string, NonNullable<ReturnType<typeof normalizeGithubRepo>>>();
    let page = 1;
    let hasNext = true;
    while (hasNext && page <= 3) {
      const url = this.githubApiUrl('/user/repos');
      url.searchParams.set('visibility', 'public');
      url.searchParams.set('affiliation', 'owner');
      url.searchParams.set('sort', 'pushed');
      url.searchParams.set('per_page', '100');
      url.searchParams.set('page', String(page));
      const response = await this.githubFetch(url, accessToken);
      if (response.status === 401) {
        await this.connections.markNeedsReauth(userId);
        throw apiError(
          409,
          ApiErrorCode.INTEGRATION_REAUTH_REQUIRED,
          'Reconnect GitHub to continue',
        );
      }
      if (response.status === 403 || response.status === 429) throw upstreamUnavailable();
      if (!response.ok) throw upstreamUnavailable();
      let payload: unknown;
      try {
        payload = await readJsonLimited(response, MAX_GITHUB_RESPONSE_BYTES);
      } catch {
        throw upstreamUnavailable();
      }
      if (!Array.isArray(payload)) throw upstreamUnavailable();
      for (const raw of payload) {
        const normalized = normalizeGithubRepo(raw);
        if (normalized) allRepos.set(normalized.githubRepoId.toString(), normalized);
      }
      hasNext = githubHasNextPage(response.headers.get('link'));
      page += 1;
    }
    const syncedAt = new Date();
    const repos = [...allRepos.values()];
    await this.prisma.$transaction(async (tx) => {
      for (const repo of repos) {
        await tx.githubRepo.upsert({
          where: { userId_githubRepoId: { userId, githubRepoId: repo.githubRepoId } },
          create: {
            userId,
            connectionId: connection.id,
            ...repo,
            syncedAt,
          },
          update: {
            connectionId: connection.id,
            fullName: repo.fullName,
            name: repo.name,
            description: repo.description,
            htmlUrl: repo.htmlUrl,
            language: repo.language,
            stars: repo.stars,
            forks: repo.forks,
            topics: repo.topics,
            isFork: repo.isFork,
            isArchived: repo.isArchived,
            pushedAt: repo.pushedAt,
            syncedAt,
          },
        });
      }
      await tx.githubRepo.deleteMany({
        where: {
          userId,
          ...(repos.length
            ? { githubRepoId: { notIn: repos.map((repo) => repo.githubRepoId) } }
            : {}),
        },
      });
      await tx.oAuthConnection.update({
        where: { id: connection.id },
        data: { lastUsedAt: syncedAt },
      });
    });
    return { count: repos.length, syncedAt: syncedAt.toISOString() };
  }

  async listRepos(userId: string) {
    const rows = await this.prisma.githubRepo.findMany({
      where: { userId },
      orderBy: [{ pushedAt: { sort: 'desc', nulls: 'last' } }, { fullName: 'asc' }],
    });
    const items: GithubRepoItem[] = rows.map(toGithubRepoItem);
    return {
      items,
      selectedCount: items.filter((item) => item.selected).length,
      maxSelected: MAX_SELECTED_REPOS,
    };
  }

  async saveSelection(userId: string, repoIds: string[]) {
    if (repoIds.length > MAX_SELECTED_REPOS)
      throw apiError(400, ApiErrorCode.VALIDATION_ERROR, 'Select no more than 10 repositories');
    const normalized = normalizeSelectionIds(repoIds);
    if (!normalized)
      throw apiError(
        400,
        ApiErrorCode.VALIDATION_ERROR,
        'Repository ids must be unique positive numbers',
      );
    return this.prisma.$transaction(async (tx) => {
      const owned = await tx.githubRepo.findMany({
        where: { userId, githubRepoId: { in: normalized } },
        select: { githubRepoId: true },
      });
      if (owned.length !== normalized.length)
        throw apiError(404, ApiErrorCode.NOT_FOUND, 'Repository not found');
      const selectedAt = new Date();
      await tx.githubRepo.updateMany({
        where: { userId },
        data: { selected: false, selectedAt: null },
      });
      if (normalized.length) {
        await tx.githubRepo.updateMany({
          where: { userId, githubRepoId: { in: normalized } },
          data: { selected: true, selectedAt },
        });
      }
      const rows = await tx.githubRepo.findMany({
        where: { userId },
        orderBy: [{ pushedAt: { sort: 'desc', nulls: 'last' } }, { fullName: 'asc' }],
      });
      const items = rows.map(toGithubRepoItem);
      return {
        items,
        selectedCount: items.filter((item) => item.selected).length,
        maxSelected: MAX_SELECTED_REPOS,
      };
    });
  }

  private isConfigured(): boolean {
    return Boolean(this.config.githubClientId && this.config.githubClientSecret);
  }

  private async exchangeCode(code: string, codeVerifier?: string) {
    const body = new URLSearchParams({
      client_id: this.config.githubClientId!,
      client_secret: this.config.githubClientSecret!,
      code,
      redirect_uri: `${this.config.webOrigin}/api/v1/integrations/github/callback`,
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    });
    const url = this.oauthUrl('/login/oauth/access_token');
    const response = await this.safeFetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'CareerAgent/1.0',
      },
      body,
    });
    if (!response.ok) throw upstreamUnavailable();
    let raw: unknown;
    try {
      raw = await readJsonLimited(response, MAX_GITHUB_RESPONSE_BYTES);
    } catch {
      throw upstreamUnavailable();
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw upstreamUnavailable();
    const token = raw as Record<string, unknown>;
    const scopes = parseGithubScopes(token.scope);
    if (
      typeof token.access_token !== 'string' ||
      !token.access_token ||
      token.access_token.length > 4096
    )
      throw upstreamUnavailable();
    return {
      accessToken: token.access_token,
      scopes,
      refreshToken: typeof token.refresh_token === 'string' ? token.refresh_token : null,
      expiresIn:
        typeof token.expires_in === 'number' && Number.isFinite(token.expires_in)
          ? token.expires_in
          : null,
    };
  }

  private async getGithubAccount(accessToken: string) {
    const response = await this.githubFetch(this.githubApiUrl('/user'), accessToken);
    if (!response.ok) return null;
    let raw: unknown;
    try {
      raw = await readJsonLimited(response, MAX_GITHUB_RESPONSE_BYTES);
    } catch {
      return null;
    }
    return accountIdentity(raw);
  }

  private async revokeToken(accessToken: string): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      const authorization = Buffer.from(
        `${this.config.githubClientId}:${this.config.githubClientSecret}`,
      ).toString('base64');
      await this.safeFetch(
        this.githubApiUrl(`/applications/${encodeURIComponent(this.config.githubClientId!)}/grant`),
        {
          method: 'DELETE',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Basic ${authorization}`,
            'Content-Type': 'application/json',
            'User-Agent': 'CareerAgent/1.0',
            'X-GitHub-Api-Version': GITHUB_API_VERSION,
          },
          body: JSON.stringify({ access_token: accessToken }),
        },
      );
    } catch {
      // Revocation is best-effort. Credentials and provider response text stay private.
    }
  }

  private githubApiUrl(path: string): URL {
    const base = this.config.githubApiBaseUrl.endsWith('/')
      ? this.config.githubApiBaseUrl
      : `${this.config.githubApiBaseUrl}/`;
    return new URL(path.replace(/^\//, ''), base);
  }

  private oauthUrl(path: string): URL {
    const base = this.config.githubOauthBaseUrl.endsWith('/')
      ? this.config.githubOauthBaseUrl
      : `${this.config.githubOauthBaseUrl}/`;
    return new URL(path.replace(/^\//, ''), base);
  }

  private async githubFetch(url: URL, accessToken: string): Promise<Response> {
    return this.safeFetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'CareerAgent/1.0',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
    });
  }

  private async safeFetch(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await safeFetch(url, init, this.config.jobsProviderTimeoutMs);
    } catch (error) {
      if (error instanceof SafeHttpError) throw upstreamUnavailable();
      throw upstreamUnavailable();
    }
  }

  private async tryFlash(userId: string, flash: OAuthFlash): Promise<void> {
    try {
      const code =
        callbackFlashCodes.has(flash.code) || flash.code === 'connected'
          ? flash.code
          : 'upstream_unavailable';
      await this.flash.setGithub(userId, { ...flash, code });
    } catch {
      // Never allow a Redis error to expose callback query values.
    }
  }
}
