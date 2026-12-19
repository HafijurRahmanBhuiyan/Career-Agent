import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import {
  toLinkedInCommentary,
  fromLinkedInCommentary,
} from '../src/modules/linkedin/linkedin.helpers';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('LinkedIn integration and publishing API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let fakeLinkedin: Server;
  let fakeBaseUrl = '';
  let publishRequests: Array<{
    body: Record<string, unknown>;
    authorization: string | undefined;
    version: string | undefined;
    restli: string | undefined;
  }> = [];
  let publishStatus = 201;
  let publishProviderCode: string | null = null;
  let tokenStatus = 200;
  let tokenScope = 'openid profile w_member_social';
  let tokenSub = 'member-test-sub';
  let tokenRequests = 0;
  let publishDelayMs = 0;
  const accessToken = 'test-only-linkedin-access-token-never-log';
  const logs = captureStdout();
  let userCounter = 0;

  function parseJson<T>(body: string): T {
    return JSON.parse(body) as T;
  }

  beforeAll(async () => {
    fakeLinkedin = createServer((request, response) => {
      void (async () => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks).toString('utf8');
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        response.setHeader('content-type', 'application/json');
        if (url.pathname === '/oauth/v2/accessToken' && request.method === 'POST') {
          tokenRequests += 1;
          response.writeHead(tokenStatus);
          response.end(
            JSON.stringify({
              access_token: accessToken,
              expires_in: 5184000,
              scope: tokenScope,
            }),
          );
          return;
        }
        if (url.pathname === '/v2/userinfo' && request.method === 'GET') {
          response.writeHead(200);
          response.end(
            JSON.stringify({
              sub: tokenSub,
              name: 'LinkedIn Test Member',
              picture: 'https://images.example.test/member.png',
            }),
          );
          return;
        }
        if (url.pathname === '/rest/posts' && request.method === 'POST') {
          publishRequests.push({
            body: JSON.parse(body) as Record<string, unknown>,
            authorization: request.headers.authorization,
            version: request.headers['linkedin-version'] as string | undefined,
            restli: request.headers['x-restli-protocol-version'] as string | undefined,
          });
          if (publishDelayMs) await new Promise((resolve) => setTimeout(resolve, publishDelayMs));
          if (publishStatus === 201) {
            response.writeHead(201, { 'x-restli-id': `urn:li:share:${publishRequests.length}` });
            response.end();
          } else {
            response.writeHead(publishStatus);
            response.end(JSON.stringify({ code: publishProviderCode ?? 'PROVIDER_ERROR' }));
          }
          return;
        }
        response.writeHead(404);
        response.end('{}');
      })();
    });
    await new Promise<void>((resolve) => fakeLinkedin.listen(0, '127.0.0.1', resolve));
    fakeBaseUrl = `http://127.0.0.1:${(fakeLinkedin.address() as AddressInfo).port}`;
    ({ app, config } = await createTestApp({
      LINKEDIN_CLIENT_ID: 'test-linkedin-client',
      LINKEDIN_CLIENT_SECRET: 'test-linkedin-secret',
      LINKEDIN_OAUTH_BASE_URL: fakeBaseUrl,
      LINKEDIN_API_BASE_URL: fakeBaseUrl,
      RATE_LIMIT_MAX: '1000',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    publishRequests = [];
    publishStatus = 201;
    publishProviderCode = null;
    tokenStatus = 200;
    tokenScope = 'openid profile w_member_social';
    tokenSub = 'member-test-sub';
    tokenRequests = 0;
    publishDelayMs = 0;
    logs.logs.length = 0;
    await clearLinkedinKeys();
  });
  afterAll(async () => {
    try {
      await clearLinkedinKeys();
      await app.close();
      await new Promise<void>((resolve, reject) =>
        fakeLinkedin.close((error) => (error ? reject(error) : resolve())),
      );
    } catch {
      /* preserve test failure */
    } finally {
      logs.restore();
    }
  });

  async function clearLinkedinKeys() {
    const redis = app.get(RedisService).client;
    for (const pattern of ['linkedin:publish:*']) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = next;
        for (let i = 0; i < keys.length; i += 100) await redis.del(...keys.slice(i, i + 100));
      } while (cursor !== '0');
    }
  }

  async function login() {
    userCounter += 1;
    const user = await prisma.user.create({
      data: {
        googleSub: `linkedin-${userCounter}-${Math.random()}`,
        email: `linkedin-${userCounter}@example.test`,
        emailVerified: true,
        name: 'LinkedIn test',
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'linkedin-e2e',
      userAgent: 'jest',
    });
    return {
      userId: user.id,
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
  async function connect(auth: { userId: string; cookie: string; csrf: string }) {
    const started = await request('POST', '/api/v1/integrations/linkedin/connect', auth);
    expect(started.statusCode).toBe(200);
    const authorize = new URL(parseJson<{ authorizeUrl: string }>(started.body).authorizeUrl);
    expect(authorize.origin).toBe(new URL(config.linkedinOauthBaseUrl).origin);
    expect(authorize.pathname).toBe('/oauth/v2/authorization');
    expect(authorize.searchParams.get('client_id')).toBe('test-linkedin-client');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `${config.webOrigin}/api/v1/integrations/linkedin/callback`,
    );
    const state = authorize.searchParams.get('state');
    expect(state).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(authorize.searchParams.get('scope')).toBe('openid profile w_member_social');
    expect(authorize.searchParams.get('response_type')).toBe('code');
    const callback = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${encodeURIComponent(state!)}&code=temporary-code&iss=${encodeURIComponent('https://www.linkedin.com')}&unknown=ignored`,
      auth,
    );
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect(callback.body).not.toContain('temporary-code');
    expect(callback.body).not.toContain(state);
    expect(logs.logs.join('\n')).not.toContain(state);
    expect(logs.logs.join('\n')).not.toContain('test-linkedin-secret');
    const status = await request('GET', '/api/v1/integrations/linkedin', auth);
    expect(
      parseJson<{
        configured: boolean;
        connected: boolean;
        account: { name: string };
        flash: { code: string };
      }>(status.body),
    ).toMatchObject({
      configured: true,
      connected: true,
      account: { name: 'LinkedIn Test Member' },
      flash: { code: 'connected' },
    });
    const statusAgain = await request('GET', '/api/v1/integrations/linkedin', auth);
    expect(parseJson<{ flash: unknown }>(statusAgain.body).flash).toBeNull();
    const connection = await prisma.oAuthConnection.findUniqueOrThrow({
      where: { userId_provider: { userId: auth.userId, provider: 'LINKEDIN' } },
    });
    expect(connection.accessTokenEnc.startsWith('v1.')).toBe(true);
    return connection;
  }

  async function createDraft(auth: { cookie: string; csrf: string }, content: string) {
    const response = await request('POST', '/api/v1/linkedin/posts', auth, { content });
    expect(response.statusCode).toBe(201);
    return parseJson<{ id: string; version: number; status: string }>(response.body);
  }

  async function approveDraft(
    auth: { cookie: string; csrf: string },
    draft: { id: string; version: number },
  ) {
    const response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/approve`, auth, {
      version: draft.version,
    });
    expect(response.statusCode).toBe(200);
    return parseJson<{ id: string; version: number; status: string }>(response.body);
  }

  it('requires a session, keeps approval bound to saved content, and sends only one escaped post on concurrent publish', async () => {
    const anonymousRoutes: Array<['GET' | 'POST' | 'PUT' | 'DELETE', string, unknown?]> = [
      ['GET', '/api/v1/integrations/linkedin'],
      ['POST', '/api/v1/integrations/linkedin/connect'],
      ['GET', '/api/v1/integrations/linkedin/callback'],
      ['DELETE', '/api/v1/integrations/linkedin'],
      ['GET', '/api/v1/linkedin/posts'],
      ['POST', '/api/v1/linkedin/posts', { content: 'anonymous post' }],
      [
        'PUT',
        '/api/v1/linkedin/posts/00000000-0000-7000-8000-000000000001',
        { version: 1, content: 'anonymous post' },
      ],
      ['DELETE', '/api/v1/linkedin/posts/00000000-0000-7000-8000-000000000001'],
      [
        'POST',
        '/api/v1/linkedin/posts/00000000-0000-7000-8000-000000000001/approve',
        { version: 1 },
      ],
      [
        'POST',
        '/api/v1/linkedin/posts/00000000-0000-7000-8000-000000000001/publish',
        { version: 1 },
      ],
    ];
    for (const [method, path, payload] of anonymousRoutes)
      expect((await request(method, path, undefined, payload)).statusCode).toBe(401);
    const auth = await login();
    await connect(auth);
    const content = 'Hello @member #tag (literal) বাংলা 🙂';
    const created = await request('POST', '/api/v1/linkedin/posts', auth, { content });
    expect(created.statusCode).toBe(201);
    const draft = parseJson<{ id: string; version: number }>(created.body);
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
          version: draft.version,
        })
      ).statusCode,
    ).toBe(409);
    expect(publishRequests).toHaveLength(0);
    const approved = await request('POST', `/api/v1/linkedin/posts/${draft.id}/approve`, auth, {
      version: draft.version,
    });
    expect(approved.statusCode).toBe(200);
    const version = parseJson<{ version: number }>(approved.body).version;
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, { version }),
      ),
    );
    expect(publishRequests).toHaveLength(1);
    const sent = publishRequests[0];
    if (!sent) throw new Error('Expected one LinkedIn publish request');
    expect(sent.authorization).toBe(`Bearer ${accessToken}`);
    expect(sent.version).toBe('202611');
    expect(sent.restli).toBe('2.0.0');
    expect(sent.body).toMatchObject({
      author: 'urn:li:person:member-test-sub',
      visibility: 'PUBLIC',
      lifecycleState: 'PUBLISHED',
      distribution: { feedDistribution: 'MAIN_FEED' },
      isReshareDisabledByAuthor: false,
      commentary: toLinkedInCommentary(content),
    });
    expect(fromLinkedInCommentary(String(sent.body.commentary))).toBe(content);
    expect(results.some((result) => result.statusCode === 200)).toBe(true);
    const history = await request('GET', '/api/v1/linkedin/posts', auth);
    const post = parseJson<{ items: Array<{ status: string; postUrl: string }> }>(history.body)
      .items[0];
    if (!post) throw new Error('Expected LinkedIn post history');
    expect(post.status).toBe('PUBLISHED');
    expect(post.postUrl).toBe('https://www.linkedin.com/feed/update/urn:li:share:1/');
    expect(JSON.stringify(sent.body)).not.toContain('test-only-linkedin-access-token');
  });

  it('requires CSRF and a valid Origin for writes', async () => {
    const auth = await login();
    const missingCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/linkedin/posts',
      headers: { cookie: auth.cookie, origin: config.webOrigin },
      payload: { content: 'valid post' },
    });
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/v1/linkedin/posts',
      headers: {
        cookie: auth.cookie,
        origin: 'https://attacker.example',
        'x-csrf-token': auth.csrf,
      },
      payload: { content: 'valid post' },
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(badOrigin.statusCode).toBe(403);
  });

  it('redirects malformed authenticated callbacks to the fixed LinkedIn page', async () => {
    const auth = await login();
    const callback = await request(
      'GET',
      '/api/v1/integrations/linkedin/callback?code=ignored&unknown=ignored',
      auth,
    );
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect((await request('GET', '/api/v1/integrations/linkedin', auth)).statusCode).toBe(200);
  });

  it('resets approval after edits and returns 404 for every foreign post route', async () => {
    const first = await login();
    const second = await login();
    const draft = await createDraft(first, 'original approved text');
    const approved = await approveDraft(first, draft);
    const edited = await request('PUT', `/api/v1/linkedin/posts/${draft.id}`, first, {
      version: approved.version,
      content: 'changed after approval',
    });
    expect(edited.statusCode).toBe(200);
    expect(parseJson<{ status: string }>(edited.body).status).toBe('DRAFT');
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, first, {
          version: approved.version + 1,
        })
      ).statusCode,
    ).toBe(409);
    for (const [method, path, payload] of [
      [
        'PUT',
        `/api/v1/linkedin/posts/${draft.id}`,
        { version: approved.version + 1, content: 'foreign update' },
      ],
      ['DELETE', `/api/v1/linkedin/posts/${draft.id}`, undefined],
      ['POST', `/api/v1/linkedin/posts/${draft.id}/approve`, { version: approved.version + 1 }],
      ['POST', `/api/v1/linkedin/posts/${draft.id}/publish`, { version: approved.version + 1 }],
    ] as const)
      expect((await request(method, path, second, payload)).statusCode).toBe(404);
    expect(publishRequests).toHaveLength(0);
  });

  it('maps LinkedIn 401, duplicate, and 5xx responses to fixed failed codes', async () => {
    const auth = await login();
    await connect(auth);
    publishStatus = 401;
    let draft = await createDraft(auth, '401 response text');
    let approved = await approveDraft(auth, draft);
    let response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(response.statusCode).toBe(200);
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'INTEGRATION_REAUTH_REQUIRED',
    );
    expect(
      (
        await prisma.oAuthConnection.findUniqueOrThrow({
          where: { userId_provider: { userId: auth.userId, provider: 'LINKEDIN' } },
        })
      ).status,
    ).toBe('NEEDS_REAUTH');

    await resetAuthDatabase(prisma);
    await clearLinkedinKeys();
    const duplicateAuth = await login();
    await connect(duplicateAuth);
    publishStatus = 422;
    publishProviderCode = 'DUPLICATE_POST';
    draft = await createDraft(duplicateAuth, 'duplicate response text');
    approved = await approveDraft(duplicateAuth, draft);
    response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, duplicateAuth, {
      version: approved.version,
    });
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'DUPLICATE_POST',
    );

    await resetAuthDatabase(prisma);
    await clearLinkedinKeys();
    const uncertainAuth = await login();
    await connect(uncertainAuth);
    publishStatus = 500;
    draft = await createDraft(uncertainAuth, 'uncertain response text');
    approved = await approveDraft(uncertainAuth, draft);
    response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, uncertainAuth, {
      version: approved.version,
    });
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'PUBLISH_UNCERTAIN',
    );
  });

  it('treats local token expiry as reauthentication without contacting LinkedIn', async () => {
    const auth = await login();
    await connect(auth);
    await prisma.oAuthConnection.update({
      where: { userId_provider: { userId: auth.userId, provider: 'LINKEDIN' } },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });
    const draft = await createDraft(auth, 'expired token post');
    const approved = await approveDraft(auth, draft);
    const response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'INTEGRATION_REAUTH_REQUIRED',
    );
    expect(publishRequests).toHaveLength(0);
  });

  it('applies the shared per-user hourly publish limit on the sixth call', async () => {
    const auth = await login();
    await connect(auth);
    for (let index = 0; index < 6; index += 1) {
      const draft = await createDraft(auth, `hourly limit post ${index}`);
      const approved = await approveDraft(auth, draft);
      const response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
        version: approved.version,
      });
      expect(response.statusCode).toBe(index < 5 ? 200 : 429);
    }
    expect(publishRequests).toHaveLength(5);
  });

  it('rejects missing, wrong, replayed, and cross-user OAuth state without exchanging a token', async () => {
    const first = await login();
    const second = await login();
    const before = tokenRequests;
    for (const path of [
      '/api/v1/integrations/linkedin/callback?code=x',
      '/api/v1/integrations/linkedin/callback?state=wrong-state&code=x',
    ]) {
      const response = await request('GET', path, first);
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    }
    const started = await request('POST', '/api/v1/integrations/linkedin/connect', first);
    const state = new URL(
      parseJson<{ authorizeUrl: string }>(started.body).authorizeUrl,
    ).searchParams.get('state');
    if (!state) throw new Error('Expected OAuth state');
    const crossUser = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=x`,
      second,
    );
    expect(crossUser.statusCode).toBe(302);
    const replay = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=x`,
      first,
    );
    expect(replay.statusCode).toBe(302);
    expect(tokenRequests).toBe(before);
    expect(await prisma.oAuthConnection.count({ where: { provider: 'LINKEDIN' } })).toBe(0);
  });

  it('handles access denial, token exchange failure, missing scope, and issuer mismatch safely', async () => {
    const auth = await login();
    const start = async () => {
      const response = await request('POST', '/api/v1/integrations/linkedin/connect', auth);
      return new URL(
        parseJson<{ authorizeUrl: string }>(response.body).authorizeUrl,
      ).searchParams.get('state')!;
    };
    let state = await start();
    let response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&error=access_denied`,
      auth,
    );
    expect(response.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect(tokenRequests).toBe(0);

    state = await start();
    tokenStatus = 500;
    response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=exchange-fails`,
      auth,
    );
    expect(response.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect(
      parseJson<{ flash: { code: string } }>(
        (await request('GET', '/api/v1/integrations/linkedin', auth)).body,
      ).flash.code,
    ).toBe('exchange_failed');

    tokenStatus = 200;
    tokenScope = 'openid profile';
    state = await start();
    response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=no-publish-scope`,
      auth,
    );
    expect(response.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect(await prisma.oAuthConnection.count({ where: { provider: 'LINKEDIN' } })).toBe(0);
    expect(
      parseJson<{ flash: { code: string } }>(
        (await request('GET', '/api/v1/integrations/linkedin', auth)).body,
      ).flash.code,
    ).toBe('scope_missing');

    const beforeIssuerMismatch = tokenRequests;
    tokenScope = 'openid profile w_member_social';
    state = await start();
    response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=ignored&iss=https%3A%2F%2Fevil.example`,
      auth,
    );
    expect(response.headers.location).toBe(`${config.webOrigin}/#linkedin`);
    expect(tokenRequests).toBe(beforeIssuerMismatch);
    expect(
      parseJson<{ flash: { code: string } }>(
        (await request('GET', '/api/v1/integrations/linkedin', auth)).body,
      ).flash.code,
    ).toBe('issuer_mismatch');
  });

  it('accepts an absent issuer and rejects an account already owned by another user', async () => {
    const first = await login();
    let started = await request('POST', '/api/v1/integrations/linkedin/connect', first);
    let state = new URL(
      parseJson<{ authorizeUrl: string }>(started.body).authorizeUrl,
    ).searchParams.get('state')!;
    let response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=accepted-without-iss`,
      first,
    );
    expect(response.statusCode).toBe(302);
    expect(
      await prisma.oAuthConnection.count({ where: { userId: first.userId, provider: 'LINKEDIN' } }),
    ).toBe(1);

    const second = await login();
    started = await request('POST', '/api/v1/integrations/linkedin/connect', second);
    state = new URL(
      parseJson<{ authorizeUrl: string }>(started.body).authorizeUrl,
    ).searchParams.get('state')!;
    response = await request(
      'GET',
      `/api/v1/integrations/linkedin/callback?state=${state}&code=account-in-use`,
      second,
    );
    expect(response.statusCode).toBe(302);
    expect(
      await prisma.oAuthConnection.count({
        where: { userId: second.userId, provider: 'LINKEDIN' },
      }),
    ).toBe(0);
    expect(
      parseJson<{ flash: { code: string } }>(
        (await request('GET', '/api/v1/integrations/linkedin', second)).body,
      ).flash.code,
    ).toBe('account_in_use');
  });

  it('supports draft CRUD, optimistic conflicts, the 100-post cap, and local history after disconnect', async () => {
    const auth = await login();
    await connect(auth);
    const draft = await createDraft(auth, 'first draft');
    const changed = await request('PUT', `/api/v1/linkedin/posts/${draft.id}`, auth, {
      version: draft.version,
      content: 'edited draft',
    });
    expect(changed.statusCode).toBe(200);
    const stale = await request('PUT', `/api/v1/linkedin/posts/${draft.id}`, auth, {
      version: draft.version,
      content: 'stale update',
    });
    expect(stale.statusCode).toBe(409);
    expect((await request('DELETE', `/api/v1/linkedin/posts/${draft.id}`, auth)).statusCode).toBe(
      204,
    );
    expect(await prisma.linkedInPost.count({ where: { id: draft.id } })).toBe(0);
    await createDraft(auth, 'replacement draft');
    const remaining = await Promise.all(
      Array.from({ length: 99 }, (_, index) =>
        request('POST', '/api/v1/linkedin/posts', auth, { content: `post ${index}` }),
      ),
    );
    expect(remaining.every((item) => item.statusCode === 201)).toBe(true);
    expect(
      (await request('POST', '/api/v1/linkedin/posts', auth, { content: '101st post' })).statusCode,
    ).toBe(422);
    await request('DELETE', '/api/v1/integrations/linkedin', auth);
    expect((await request('GET', '/api/v1/linkedin/posts', auth)).statusCode).toBe(200);
    expect(await prisma.linkedInPost.count({ where: { userId: auth.userId } })).toBe(100);
  });

  it('consumes approval after success or failure and safely maps timeout and version errors', async () => {
    const auth = await login();
    await connect(auth);
    let draft = await createDraft(auth, 'successful one-use approval');
    let approved = await approveDraft(auth, draft);
    let response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(response.statusCode).toBe(200);
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
          version: approved.version,
        })
      ).statusCode,
    ).toBe(409);

    publishStatus = 426;
    publishProviderCode = 'NONEXISTENT_VERSION';
    draft = await createDraft(auth, 'failed one-use approval');
    approved = await approveDraft(auth, draft);
    response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'PUBLISH_REJECTED',
    );
    expect(logs.logs.join('\n')).toContain('NONEXISTENT_VERSION');
    expect(response.body).not.toContain('NONEXISTENT_VERSION');
    expect(logs.logs.join('\n')).not.toContain('failed one-use approval');
    expect(logs.logs.join('\n')).not.toContain(accessToken);
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
          version: approved.version,
        })
      ).statusCode,
    ).toBe(409);

    publishStatus = 201;
    publishProviderCode = null;
    publishDelayMs = 9000;
    draft = await createDraft(auth, 'timeout outcome');
    approved = await approveDraft(auth, draft);
    response = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(parseJson<{ post: { errorCode: string } }>(response.body).post.errorCode).toBe(
      'PUBLISH_UNCERTAIN',
    );
    expect(publishRequests).toHaveLength(3);
  });

  it('cascades user deletion and enforces database post checks', async () => {
    const auth = await login();
    const draft = await createDraft(auth, 'constraint seed');
    await expect(
      prisma.linkedInPost.update({ where: { id: draft.id }, data: { content: '' } }),
    ).rejects.toThrow();
    await expect(
      prisma.linkedInPost.update({ where: { id: draft.id }, data: { version: 0 } }),
    ).rejects.toThrow();
    await prisma.user.delete({ where: { id: auth.userId } });
    expect(await prisma.linkedInPost.count({ where: { userId: auth.userId } })).toBe(0);
  });

  it('does not publish an old body when approval races an edit, and sweeps stale publishing rows', async () => {
    const auth = await login();
    await connect(auth);
    const original = 'original text that must not publish';
    const edited = 'new text after concurrent edit';
    const draft = await createDraft(auth, original);
    // Sending both writes concurrently makes the winner depend on database
    // scheduling: when approval wins, the old body is legitimately approved and
    // publishing it is correct, so the assertion below is not stable. Land the
    // edit first, then replay the approval that raced it with the stale version.
    const edit = await request('PUT', `/api/v1/linkedin/posts/${draft.id}`, auth, {
      version: draft.version,
      content: edited,
    });
    expect(edit.statusCode).toBe(200);
    const approval = await request('POST', `/api/v1/linkedin/posts/${draft.id}/approve`, auth, {
      version: draft.version,
    });
    expect(approval.statusCode).toBe(409);
    const current = await prisma.linkedInPost.findUniqueOrThrow({ where: { id: draft.id } });
    expect(current.status).toBe('DRAFT');
    expect(current.content).toBe(edited);
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
          version: current.version,
        })
      ).statusCode,
    ).toBe(409);
    expect(publishRequests).toHaveLength(0);

    const approved = await approveDraft(auth, current);
    const result = await request('POST', `/api/v1/linkedin/posts/${draft.id}/publish`, auth, {
      version: approved.version,
    });
    expect(result.statusCode).toBe(200);
    expect(publishRequests[0]?.body.commentary).toBe(toLinkedInCommentary(edited));
    expect(publishRequests[0]?.body.commentary).not.toBe(toLinkedInCommentary(original));

    const stuck = await createDraft(auth, 'stuck publishing');
    const stuckAt = new Date(Date.now() - 3 * 60_000);
    await prisma.linkedInPost.update({
      where: { id: stuck.id },
      data: {
        status: 'PUBLISHING',
        approvedHash: 'a'.repeat(64),
        approvedAt: stuckAt,
        updatedAt: stuckAt,
      },
    });
    const listed = await request('GET', '/api/v1/linkedin/posts', auth);
    const swept = parseJson<{ items: Array<{ id: string; status: string; errorCode: string }> }>(
      listed.body,
    ).items.find((item) => item.id === stuck.id);
    expect(swept).toMatchObject({ status: 'FAILED', errorCode: 'PUBLISH_UNCERTAIN' });
  });
});
