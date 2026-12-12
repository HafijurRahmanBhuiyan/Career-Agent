import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('GitHub integration API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let fakeGithub: Server;
  let fakeBaseUrl = '';
  let fakeGithubIssuer = '';
  let tokenScope = '';
  let tokenStatus = 200;
  let githubStatus = 200;
  let githubAccountId = 731;
  let githubLogin = 'career-agent-test';
  let reposStatus = 200;
  let revokeRequests = 0;
  let tokenExchangeRequests = 0;
  let tokenInvalidJson = false;
  let reposByPage: Record<number, unknown[]> = {};
  const fakeAccessToken = 'test-only-github-access-token-never-log';
  const capture = captureStdout();

  beforeAll(async () => {
    fakeGithub = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      response.setHeader('content-type', 'application/json');
      if (url.pathname === '/login/oauth/access_token' && request.method === 'POST') {
        tokenExchangeRequests += 1;
        if (tokenInvalidJson) {
          response.writeHead(200);
          response.end('{');
          return;
        }
        response.writeHead(tokenStatus);
        response.end(
          JSON.stringify(
            tokenStatus === 200
              ? { access_token: fakeAccessToken, token_type: 'bearer', scope: tokenScope }
              : { error: 'bad_verification_code' },
          ),
        );
        return;
      }
      if (
        url.pathname === '/applications/test-github-client/grant' &&
        request.method === 'DELETE'
      ) {
        revokeRequests += 1;
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === '/user' && request.method === 'GET') {
        response.writeHead(githubStatus);
        response.end(
          JSON.stringify({
            id: githubAccountId,
            login: githubLogin,
            avatar_url: 'https://avatars.example.test/u/731',
          }),
        );
        return;
      }
      if (url.pathname === '/user/repos' && request.method === 'GET') {
        if (reposStatus !== 200) {
          response.writeHead(
            reposStatus,
            reposStatus === 403 ? { 'x-ratelimit-remaining': '0' } : {},
          );
          response.end('{}');
          return;
        }
        const page = Number(url.searchParams.get('page') ?? '1');
        response.writeHead(200, {
          link: page < 3 ? `<${fakeBaseUrl}/user/repos?page=${page + 1}>; rel="next"` : '',
        });
        response.end(JSON.stringify(reposByPage[page] ?? []));
        return;
      }
      response.writeHead(404);
      response.end('{}');
    });
    await new Promise<void>((resolve) => fakeGithub.listen(0, '127.0.0.1', resolve));
    fakeBaseUrl = `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`;
    fakeGithubIssuer = `${fakeBaseUrl}/login/oauth`;
    ({ app, config } = await createTestApp({
      GITHUB_CLIENT_ID: 'test-github-client',
      GITHUB_CLIENT_SECRET: 'test-github-secret',
      GITHUB_OAUTH_BASE_URL: fakeBaseUrl,
      GITHUB_API_BASE_URL: fakeBaseUrl,
      GITHUB_REQUESTS_PER_MINUTE: '12',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    await clearOauthKeys();
    tokenScope = '';
    tokenStatus = 200;
    githubStatus = 200;
    githubAccountId = 731;
    githubLogin = 'career-agent-test';
    reposStatus = 200;
    revokeRequests = 0;
    tokenExchangeRequests = 0;
    tokenInvalidJson = false;
    reposByPage = {};
    capture.logs.length = 0;
  });

  afterAll(async () => {
    try {
      await clearOauthKeys();
      await app.close();
      await new Promise<void>((resolve, reject) =>
        fakeGithub.close((error) => (error ? reject(error) : resolve())),
      );
    } finally {
      capture.restore();
    }
  });

  async function clearOauthKeys() {
    const redis = app.get(RedisService).client;
    for (const prefix of ['oauth:state:*', 'oauth:flash:*']) {
      const found: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', prefix, 'COUNT', 100);
        cursor = next;
        found.push(...keys);
      } while (cursor !== '0');
      for (let offset = 0; offset < found.length; offset += 100) {
        await redis.del(...found.slice(offset, offset + 100));
      }
    }
  }

  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `github-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'github-e2e',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
  }

  function request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    auth?: { cookie: string; csrf: string },
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'GET' ? {} : { origin: config.webOrigin }),
        ...(method === 'GET' || !auth ? {} : { 'x-csrf-token': auth.csrf }),
      },
      payload: payload as Record<string, unknown>,
    });
  }

  async function connectState(auth: { cookie: string; csrf: string }): Promise<string> {
    const connected = await request('POST', '/api/v1/integrations/github/connect', auth);
    expect(connected.statusCode).toBe(200);
    const authorizeUrl = new URL(
      (JSON.parse(connected.body) as { authorizeUrl: string }).authorizeUrl,
    );
    expect(authorizeUrl.pathname).toBe('/login/oauth/authorize');
    expect(authorizeUrl.searchParams.has('scope')).toBe(false);
    expect(authorizeUrl.searchParams.get('client_id')).toBe('test-github-client');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(
      `${config.webOrigin}/api/v1/integrations/github/callback`,
    );
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    return authorizeUrl.searchParams.get('state') ?? '';
  }

  function callbackUrl(
    state: string,
    params = 'code=temporary-code',
    issuer: string | null = fakeGithubIssuer,
  ): string {
    const query = new URLSearchParams(params);
    query.set('state', state);
    if (issuer !== null) query.set('iss', issuer);
    return `/api/v1/integrations/github/callback?${query.toString()}`;
  }

  function repo(id: number, name: string, extra: Record<string, unknown> = {}) {
    return {
      id,
      full_name: `career-agent-test/${name}`,
      name,
      description: `${name} public repository`,
      html_url: `https://github.com/career-agent-test/${name}`,
      language: 'TypeScript',
      stargazers_count: id,
      forks_count: 0,
      topics: ['career-agent'],
      fork: false,
      archived: false,
      pushed_at: `2026-12-0${Math.min(id, 9)}T00:00:00Z`,
      ...extra,
    };
  }

  function containsAny(value: string, candidates: string[]): boolean {
    return candidates.some((candidate) => candidate.length > 0 && value.includes(candidate));
  }

  it('requires a session and Origin/CSRF on writes', async () => {
    for (const [method, path] of [
      ['GET', '/api/v1/integrations/github'],
      ['GET', '/api/v1/integrations/github/callback?code=x&state=x'],
      ['POST', '/api/v1/integrations/github/connect'],
      ['POST', '/api/v1/integrations/github/repos/sync'],
      ['GET', '/api/v1/integrations/github/repos'],
      ['PUT', '/api/v1/integrations/github/repos/selection'],
      ['DELETE', '/api/v1/integrations/github'],
    ] as const) {
      expect((await request(method, path)).statusCode).toBe(401);
    }
    const auth = await login('csrf@example.com');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/integrations/github/connect',
          headers: { cookie: auth.cookie, origin: config.webOrigin },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/integrations/github/repos/selection',
          headers: {
            cookie: auth.cookie,
            origin: 'https://bad.example',
            'x-csrf-token': auth.csrf,
          },
          payload: { repoIds: [] },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('completes read-only OAuth, encrypts the token, and consumes the flash once', async () => {
    const auth = await login('connected@example.com');
    const state = await connectState(auth);
    const callback = await request('GET', callbackUrl(state), auth);
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${config.webOrigin}/#github`);
    const connection = await prisma.oAuthConnection.findUnique({
      where: { userId_provider: { userId: auth.user.id, provider: 'GITHUB' } },
    });
    expect(
      Boolean(
        connection &&
        connection.accessTokenEnc.startsWith('v1.') &&
        !connection.accessTokenEnc.includes(fakeAccessToken),
      ),
    ).toBe(true);
    expect(connection?.providerLogin).toBe('career-agent-test');
    expect(connection?.scopes).toEqual([]);
    const first = await request('GET', '/api/v1/integrations/github', auth);
    const second = await request('GET', '/api/v1/integrations/github', auth);
    expect((JSON.parse(first.body) as { flash: unknown }).flash).toEqual({
      type: 'success',
      code: 'connected',
    });
    expect((JSON.parse(second.body) as { flash: unknown }).flash).toBeNull();
    expect(first.body.includes(fakeAccessToken)).toBe(false);
    const sensitiveValues = [fakeAccessToken, 'temporary-code', state, 'test-github-secret'];
    expect(containsAny(`${callback.body}${first.body}${second.body}`, sensitiveValues)).toBe(false);
    expect(containsAny(capture.logs.join(''), sensitiveValues)).toBe(false);
  });

  it('rejects replayed, other-user, and broad-scope callback state safely', async () => {
    const owner = await login('state-owner@example.com');
    const other = await login('state-other@example.com');
    const state = await connectState(owner);
    await request('GET', callbackUrl(state), other);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', other)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'invalid_state' });
    await request('GET', callbackUrl(state), owner);
    expect(await prisma.oAuthConnection.count()).toBe(0);

    tokenScope = 'repo';
    const broadState = await connectState(owner);
    const beforeRevoke = revokeRequests;
    await request('GET', callbackUrl(broadState), owner);
    expect(await prisma.oAuthConnection.count()).toBe(0);
    expect(revokeRequests).toBe(beforeRevoke + 1);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', owner)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'scope_too_broad' });
  });

  it('handles missing state, access denial, and token exchange failure with fixed flashes', async () => {
    const auth = await login('callback-errors@example.com');
    expect(
      (await request('GET', '/api/v1/integrations/github/callback?code=temporary-code', auth))
        .statusCode,
    ).toBe(302);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'invalid_state' });

    const deniedState = await connectState(auth);
    await request('GET', callbackUrl(deniedState, 'error=access_denied'), auth);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'access_denied' });

    tokenStatus = 500;
    const failedState = await connectState(auth);
    await request('GET', callbackUrl(failedState), auth);
    expect(await prisma.oAuthConnection.count()).toBe(0);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'exchange_failed' });
  });

  it('validates the RFC 9207 issuer and always redirects for malformed or unexpected callbacks', async () => {
    const auth = await login('issuer-check@example.com');
    const mismatchState = await connectState(auth);
    const beforeMismatchExchange = tokenExchangeRequests;
    const mismatch = await request(
      'GET',
      callbackUrl(mismatchState, 'code=temporary-code', 'https://attacker.example'),
      auth,
    );
    expect(mismatch.statusCode).toBe(302);
    expect(mismatch.headers.location).toBe(`${config.webOrigin}/#github`);
    expect(tokenExchangeRequests).toBe(beforeMismatchExchange);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'issuer_mismatch' });

    const unknownState = await connectState(auth);
    const unknown = await request('GET', `${callbackUrl(unknownState)}&unrecognized=ignored`, auth);
    expect(unknown.statusCode).toBe(302);
    expect(await prisma.oAuthConnection.count()).toBe(1);

    const missingIssuerState = await connectState(auth);
    const missingIssuer = await request(
      'GET',
      callbackUrl(missingIssuerState, 'code=temporary-code', null),
      auth,
    );
    expect(missingIssuer.statusCode).toBe(302);
    expect(await prisma.oAuthConnection.count()).toBe(1);

    const oversized = await request(
      'GET',
      `/api/v1/integrations/github/callback?code=${'x'.repeat(513)}&state=state`,
      auth,
    );
    expect(oversized.statusCode).toBe(302);
    expect(oversized.headers.location).toBe(`${config.webOrigin}/#github`);
    expect(oversized.body).not.toContain('VALIDATION_ERROR');
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'invalid_state' });

    const duplicate = await request(
      'GET',
      '/api/v1/integrations/github/callback?code=one&code=two&state=state',
      auth,
    );
    expect(duplicate.statusCode).toBe(302);
    expect(duplicate.headers.location).toBe(`${config.webOrigin}/#github`);
    expect(duplicate.body).not.toContain('VALIDATION_ERROR');
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'invalid_state' });

    tokenInvalidJson = true;
    const exceptionState = await connectState(auth);
    const exception = await request('GET', callbackUrl(exceptionState), auth);
    expect(exception.statusCode).toBe(302);
    expect(exception.headers.location).toBe(`${config.webOrigin}/#github`);
    expect(exception.body).not.toContain('VALIDATION_ERROR');
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', auth)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'exchange_failed' });
  });

  it('rejects an account in use and removes old repos when the user changes accounts', async () => {
    const owner = await login('github-owner@example.com');
    const other = await login('github-other@example.com');
    const ownerState = await connectState(owner);
    await request('GET', callbackUrl(ownerState), owner);
    const otherState = await connectState(other);
    await request('GET', callbackUrl(otherState), other);
    expect(await prisma.oAuthConnection.count()).toBe(1);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github', other)).body) as {
          flash: unknown;
        }
      ).flash,
    ).toEqual({ type: 'error', code: 'account_in_use' });

    reposByPage = { 1: [repo(21, 'old-account-repo')] };
    expect(
      (await request('POST', '/api/v1/integrations/github/repos/sync', owner)).statusCode,
    ).toBe(200);
    githubAccountId = 732;
    githubLogin = 'career-agent-new-account';
    const reconnectState = await connectState(owner);
    await request('GET', callbackUrl(reconnectState), owner);
    expect((await prisma.oAuthConnection.findFirst())?.providerAccountId).toBe('732');
    expect(await prisma.githubRepo.count()).toBe(0);
  });

  it('syncs three pages, preserves selected repositories, and isolates ownership', async () => {
    const owner = await login('repo-owner@example.com');
    const other = await login('repo-other@example.com');
    const state = await connectState(owner);
    await request('GET', callbackUrl(state), owner);
    reposByPage = {
      1: [repo(1, 'first')],
      2: [repo(2, 'second')],
      3: [repo(3, 'third'), repo(4, 'private', { private: true })],
    };
    const sync = await request('POST', '/api/v1/integrations/github/repos/sync', owner);
    expect(sync.statusCode).toBe(200);
    expect((JSON.parse(sync.body) as { count: number }).count).toBe(3);
    const list = JSON.parse(
      (await request('GET', '/api/v1/integrations/github/repos', owner)).body,
    ) as { items: Array<{ id: string }> };
    expect(list.items.map((item) => item.id).sort()).toEqual(['1', '2', '3']);
    const selection = await request('PUT', '/api/v1/integrations/github/repos/selection', owner, {
      repoIds: ['1', '3'],
    });
    expect((JSON.parse(selection.body) as { selectedCount: number }).selectedCount).toBe(2);
    expect(
      (
        await request('PUT', '/api/v1/integrations/github/repos/selection', owner, {
          repoIds: Array.from({ length: 11 }, (_, index) => String(index + 1)),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await request('PUT', '/api/v1/integrations/github/repos/selection', owner, {
          repoIds: ['1', '01'],
        })
      ).statusCode,
    ).toBe(400);
    const unchanged = await request('PUT', '/api/v1/integrations/github/repos/selection', owner, {
      repoIds: ['999'],
    });
    expect(unchanged.statusCode).toBe(404);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github/repos', owner)).body) as {
          selectedCount: number;
        }
      ).selectedCount,
    ).toBe(2);
    reposByPage = { 1: [repo(1, 'first'), repo(2, 'second')] };
    const refreshed = await request('POST', '/api/v1/integrations/github/repos/sync', owner);
    expect((JSON.parse(refreshed.body) as { count: number }).count).toBe(2);
    const afterRemoval = JSON.parse(
      (await request('GET', '/api/v1/integrations/github/repos', owner)).body,
    ) as { items: Array<{ id: string }>; selectedCount: number };
    expect(afterRemoval.items.map((item) => item.id).sort()).toEqual(['1', '2']);
    expect(afterRemoval.selectedCount).toBe(1);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github/repos', other)).body) as {
          items: unknown[];
        }
      ).items,
    ).toEqual([]);
    expect(
      (
        await request('PUT', '/api/v1/integrations/github/repos/selection', other, {
          repoIds: ['1'],
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        JSON.parse((await request('GET', '/api/v1/integrations/github/repos', owner)).body) as {
          selectedCount: number;
        }
      ).selectedCount,
    ).toBe(1);
    expect(
      (await request('POST', '/api/v1/integrations/github/repos/sync', other)).statusCode,
    ).toBe(409);
  });

  it('marks a revoked connection for reauthentication and disconnects idempotently', async () => {
    const auth = await login('disconnect@example.com');
    const state = await connectState(auth);
    await request('GET', callbackUrl(state), auth);
    reposStatus = 401;
    const failedSync = await request('POST', '/api/v1/integrations/github/repos/sync', auth);
    expect(failedSync.statusCode).toBe(409);
    expect((JSON.parse(failedSync.body) as { error: { code: string } }).error.code).toBe(
      'INTEGRATION_REAUTH_REQUIRED',
    );
    expect((await prisma.oAuthConnection.findFirst())?.status).toBe('NEEDS_REAUTH');
    reposStatus = 200;
    const firstDelete = await request('DELETE', '/api/v1/integrations/github', auth);
    const secondDelete = await request('DELETE', '/api/v1/integrations/github', auth);
    expect(firstDelete.statusCode).toBe(204);
    expect(secondDelete.statusCode).toBe(204);
    expect(await prisma.oAuthConnection.count()).toBe(0);
    expect(revokeRequests).toBe(1);
  });

  it('maps GitHub rate-limit exhaustion to UPSTREAM_UNAVAILABLE and cascades user deletion', async () => {
    const auth = await login('rate-limit@example.com');
    const state = await connectState(auth);
    await request('GET', callbackUrl(state), auth);
    reposStatus = 403;
    const limited = await request('POST', '/api/v1/integrations/github/repos/sync', auth);
    expect(limited.statusCode).toBe(503);
    expect((JSON.parse(limited.body) as { error: { code: string } }).error.code).toBe(
      'UPSTREAM_UNAVAILABLE',
    );
    reposStatus = 200;
    reposByPage = { 1: [repo(31, 'cascade-repo')] };
    expect((await request('POST', '/api/v1/integrations/github/repos/sync', auth)).statusCode).toBe(
      200,
    );
    await prisma.user.delete({ where: { id: auth.user.id } });
    expect(await prisma.oAuthConnection.count()).toBe(0);
    expect(await prisma.githubRepo.count()).toBe(0);
  });

  it('enforces the OAuth and repository database checks', async () => {
    const auth = await login('constraints@example.com');
    const blankLoginRejected = await prisma.oAuthConnection
      .create({
        data: {
          userId: auth.user.id,
          provider: 'GITHUB',
          providerAccountId: '991',
          providerLogin: ' ',
          accessTokenEnc: 'v1.test-ciphertext',
        },
      })
      .then(
        () => false,
        () => true,
      );
    expect(blankLoginRejected).toBe(true);
    const connection = await prisma.oAuthConnection.create({
      data: {
        userId: auth.user.id,
        provider: 'GITHUB',
        providerAccountId: '992',
        providerLogin: 'constraint-test',
        accessTokenEnc: 'v1.test-ciphertext',
      },
    });
    const negativeCountRejected = await prisma.githubRepo
      .create({
        data: {
          userId: auth.user.id,
          connectionId: connection.id,
          githubRepoId: 993n,
          fullName: 'constraint-test/invalid',
          name: 'invalid',
          htmlUrl: 'https://github.com/constraint-test/invalid',
          stars: -1,
          forks: 0,
          isFork: false,
          isArchived: false,
          syncedAt: new Date(),
        },
      })
      .then(
        () => false,
        () => true,
      );
    expect(negativeCountRejected).toBe(true);
  });
});
