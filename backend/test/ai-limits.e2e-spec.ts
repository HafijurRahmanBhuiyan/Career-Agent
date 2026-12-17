import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AiProviderKind, UserRole } from '../src/generated/prisma/client';
import { AppConfigService } from '../src/config/app-config.service';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { AiService } from '../src/modules/ai/ai.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('AI usage limits API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let server: Server;
  let baseUrl: string;
  let providerStatus = 200;
  let logs: string[];
  let stdout: ReturnType<typeof captureStdout>;
  const redisKeys = new Set<string>();
  const key = Buffer.alloc(32, 7).toString('base64');

  beforeAll(async () => {
    stdout = captureStdout();
    logs = stdout.logs;
    server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        if (providerStatus === 429) {
          response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '17' });
          response.end(JSON.stringify({ error: { message: 'private test provider error' } }));
          return;
        }
        response.writeHead(providerStatus, {
          'content-type': 'application/json',
          'x-ratelimit-limit-requests': '14400',
          'x-ratelimit-remaining-requests': '14371',
          'x-ratelimit-reset-requests': '2m59.56s',
          'x-ratelimit-limit-tokens': '18000',
          'x-ratelimit-remaining-tokens': '17997',
          'x-ratelimit-reset-tokens': '7.66s',
        });
        response.end(
          JSON.stringify({
            id: 'limits-test',
            object: 'chat.completion',
            created: 1,
            model: 'test-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    ({ app, config } = await createTestApp({
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      AI_DAILY_TOKEN_LIMIT: '300000',
      AI_DAILY_TOKEN_LIMIT_MAX: '500000',
      ENCRYPTION_KEYS: JSON.stringify({ test: key }),
      ENCRYPTION_KEY_ID: 'test',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    await clearOwnedRedisKeys();
    providerStatus = 200;
    logs.length = 0;
  });

  async function clearOwnedRedisKeys() {
    const redis = app.get(RedisService).client;
    let cursor = '0';
    do {
      const [next, found] = await redis.scan(cursor, 'MATCH', 'ai:*', 'COUNT', 100);
      cursor = next;
      const owned = found.filter((item) => redisKeys.has(item));
      if (owned.length) await redis.del(...owned);
    } while (cursor !== '0');
    redisKeys.clear();
  }

  afterAll(async () => {
    try {
      await clearOwnedRedisKeys();
      await app.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    } finally {
      stdout.restore();
    }
  });

  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `ai-limits-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'ai-limits-test',
      userAgent: 'jest',
    });
    redisKeys.add(`ai:rpm:${user.id}`);
    redisKeys.add(`ai:test:${user.id}`);
    redisKeys.add(`ai:limits-refresh:${user.id}`);
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
  }

  function request(
    method: 'GET' | 'POST' | 'PUT',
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

  async function addProvider(auth: { cookie: string; csrf: string }) {
    const response = await request('POST', '/api/v1/ai/providers', auth, {
      kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
      displayName: 'Limits local',
      baseUrl,
      model: 'test-model',
      apiKey: 'limits-test-provider-key',
    });
    expect(response.statusCode).toBe(201);
    const provider = JSON.parse(response.body) as { id: string };
    redisKeys.add(`ai:limits:${provider.id}`);
    return provider.id;
  }

  it('requires sessions and Origin/CSRF on settings writes', async () => {
    expect((await request('GET', '/api/v1/ai/limits')).statusCode).toBe(401);
    const auth = await login('csrf@example.com');
    const noCsrf = await app.inject({
      method: 'PUT',
      url: '/api/v1/ai/settings',
      headers: { cookie: auth.cookie, origin: config.webOrigin },
      payload: { dailyTokenLimit: 12000 },
    });
    expect(noCsrf.statusCode).toBe(403);
    const badOrigin = await app.inject({
      method: 'PUT',
      url: '/api/v1/ai/settings',
      headers: {
        cookie: auth.cookie,
        origin: 'https://invalid.example',
        'x-csrf-token': auth.csrf,
      },
      payload: { dailyTokenLimit: 12000 },
    });
    expect(badOrigin.statusCode).toBe(403);
  });

  it('validates custom budget values, resets to default, and scopes settings per user', async () => {
    const owner = await login('settings-owner@example.com');
    const other = await login('settings-other@example.com');
    for (const value of [999, 500001, 1.5])
      expect(
        (await request('PUT', '/api/v1/ai/settings', owner, { dailyTokenLimit: value })).statusCode,
      ).toBe(400);
    expect(
      (await request('PUT', '/api/v1/ai/settings', owner, { dailyTokenLimit: 120000, extra: true }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request('PUT', '/api/v1/ai/settings', owner, { dailyTokenLimit: 120000 })).statusCode,
    ).toBe(200);
    expect(
      (
        await request('GET', '/api/v1/ai/limits', owner).then((response) =>
          response.json<{ account: { dailyTokenLimit: number; isCustom: boolean } }>(),
        )
      ).account,
    ).toMatchObject({
      dailyTokenLimit: 120000,
      isCustom: true,
    });
    expect(
      (
        await request('GET', '/api/v1/ai/limits', other).then((response) =>
          response.json<{ account: { dailyTokenLimit: number; isCustom: boolean } }>(),
        )
      ).account,
    ).toMatchObject({
      dailyTokenLimit: 300000,
      isCustom: false,
    });
    expect(
      (await request('PUT', '/api/v1/ai/settings', owner, { dailyTokenLimit: null })).json(),
    ).toMatchObject({ dailyTokenLimit: 300000, isCustom: false });
  });

  it('computes rolling usage from successful rows inside the 24-hour window', async () => {
    const auth = await login('usage@example.com');
    const providerId = await addProvider(auth);
    const provider = await prisma.aiProviderConfig.findFirstOrThrow({ where: { id: providerId } });
    const now = Date.now();
    await prisma.aiUsageRecord.createMany({
      data: [
        {
          userId: auth.user.id,
          providerConfigId: providerId,
          providerKind: provider.kind,
          model: 'm',
          feature: 'test',
          inputTokens: 120,
          outputTokens: 80,
          tokensEstimated: false,
          latencyMs: 10,
          success: true,
          createdAt: new Date(now - 60 * 60 * 1000),
        },
        {
          userId: auth.user.id,
          providerConfigId: providerId,
          providerKind: provider.kind,
          model: 'm',
          feature: 'test',
          inputTokens: 900,
          outputTokens: 100,
          tokensEstimated: false,
          latencyMs: 10,
          success: true,
          createdAt: new Date(now - 24 * 60 * 60 * 1000 - 60_000),
        },
        {
          userId: auth.user.id,
          providerConfigId: providerId,
          providerKind: provider.kind,
          model: 'm',
          feature: 'test',
          inputTokens: 99,
          outputTokens: 99,
          tokensEstimated: false,
          latencyMs: 10,
          success: false,
          errorCode: 'RATE_LIMITED',
          createdAt: new Date(now - 2 * 60 * 60 * 1000),
        },
      ],
    });
    const body = await request('GET', '/api/v1/ai/limits', auth).then((response) =>
      response.json<{
        account: Record<string, unknown>;
        providers: Array<{ usage: Record<string, unknown>; reported: Record<string, unknown> }>;
      }>(),
    );
    expect(body.account).toMatchObject({
      usedTokens: 200,
      remainingTokens: 299800,
      window: 'rolling-24h',
    });
  });

  it('counts failed attempts in requests and failures but excludes their tokens', async () => {
    const auth = await login('failed-usage@example.com');
    const providerId = await addProvider(auth);
    const provider = await prisma.aiProviderConfig.findFirstOrThrow({ where: { id: providerId } });
    const recent = Date.now() - 60 * 60 * 1000;
    await prisma.aiUsageRecord.createMany({
      data: [
        {
          userId: auth.user.id,
          providerConfigId: providerId,
          providerKind: provider.kind,
          model: 'm',
          feature: 'test',
          inputTokens: 120,
          outputTokens: 80,
          tokensEstimated: false,
          latencyMs: 10,
          success: true,
          createdAt: new Date(recent),
        },
        {
          userId: auth.user.id,
          providerConfigId: providerId,
          providerKind: provider.kind,
          model: 'm',
          feature: 'test',
          inputTokens: 99,
          outputTokens: 99,
          tokensEstimated: false,
          latencyMs: 10,
          success: false,
          errorCode: 'RATE_LIMITED',
          createdAt: new Date(recent + 1000),
        },
      ],
    });
    const body = await request('GET', '/api/v1/ai/limits', auth).then((response) =>
      response.json<{ providers: Array<{ usage: Record<string, unknown> }> }>(),
    );
    expect(body.providers[0]?.usage).toMatchObject({
      requests24h: 2,
      tokens24h: 200,
      failures24h: 1,
      tokens30d: 200,
    });
  });

  it('captures only normalized provider headers on success and retry-after on errors', async () => {
    const auth = await login('provider-snapshot@example.com');
    const providerId = await addProvider(auth);
    const test = await request('POST', `/api/v1/ai/providers/${providerId}/test`, auth, {});
    expect(test.statusCode).toBe(200);
    const withSnapshot = await request('GET', '/api/v1/ai/limits', auth).then((response) =>
      response.json<{
        providers: Array<{ reported: Record<string, unknown> }>;
      }>(),
    );
    expect(withSnapshot.providers[0]?.reported).toMatchObject({
      source: 'HEADERS',
      requests: { limit: 14400, remaining: 14371 },
      tokens: { limit: 18000, remaining: 17997 },
    });
    expect(JSON.stringify(withSnapshot)).not.toContain('x-ratelimit');
    expect(JSON.stringify(withSnapshot)).not.toContain('limits-test-provider-key');
    providerStatus = 429;
    const failedTest = await request('POST', `/api/v1/ai/providers/${providerId}/test`, auth, {});
    expect(failedTest.statusCode).toBe(200);
    expect(failedTest.body).toContain('RATE_LIMITED');
    const refreshed = await request('GET', '/api/v1/ai/limits', auth).then((response) =>
      response.json<{
        providers: Array<{ reported: Record<string, unknown> }>;
      }>(),
    );
    expect(refreshed.providers[0]?.reported).toMatchObject({ retryAfterSeconds: 17 });
    expect(logs.join('')).not.toContain('private test provider error');
    expect(logs.join('')).not.toContain('limits-test-provider-key');
  });

  it('returns false for unsupported provider refreshes, hides foreign ids, and shares Redis counters', async () => {
    const owner = await login('refresh-owner@example.com');
    const other = await login('refresh-other@example.com');
    const providerId = await addProvider(owner);
    expect(
      (
        await request('POST', `/api/v1/ai/providers/${providerId}/limits/refresh`, owner, {})
      ).json(),
    ).toEqual({ supported: false });
    expect(
      (await request('POST', `/api/v1/ai/providers/${providerId}/limits/refresh`, other, {}))
        .statusCode,
    ).toBe(404);
    for (let index = 0; index < 5; index += 1) {
      expect(
        (await request('POST', `/api/v1/ai/providers/${providerId}/limits/refresh`, owner, {}))
          .statusCode,
      ).toBe(200);
    }
    expect(
      (await request('POST', `/api/v1/ai/providers/${providerId}/limits/refresh`, owner, {}))
        .statusCode,
    ).toBe(429);
    const configService = app.get(AppConfigService);
    const peer = new RedisService(configService);
    await peer.onModuleInit();
    const sharedKey = `ai:rpm:shared-test-${owner.user.id}`;
    redisKeys.add(sharedKey);
    try {
      const first = await app.get(RedisService).incrementFixedWindow(sharedKey, 60);
      const second = await peer.incrementFixedWindow(sharedKey, 60);
      expect(first.count).toBe(1);
      expect(second.count).toBe(2);
    } finally {
      await peer.onModuleDestroy();
    }
  });

  it('uses the current account budget on each generation check and reports the shared Redis counter', async () => {
    const auth = await login('budget-enforcement@example.com');
    const providerId = await addProvider(auth);
    const provider = await prisma.aiProviderConfig.findFirstOrThrow({ where: { id: providerId } });
    await prisma.aiUsageRecord.create({
      data: {
        userId: auth.user.id,
        providerConfigId: providerId,
        providerKind: provider.kind,
        model: 'test-model',
        feature: 'budget-seed',
        inputTokens: 700,
        outputTokens: 400,
        tokensEstimated: false,
        latencyMs: 5,
        success: true,
      },
    });
    const ai = app.get(AiService);
    await request('PUT', '/api/v1/ai/settings', auth, { dailyTokenLimit: 1000 });
    await expect(
      ai.generate(auth.user.id, {
        feature: 'limits-e2e',
        messages: [{ role: 'user', content: 'short' }],
      }),
    ).rejects.toMatchObject({ code: 'AI_LIMIT_REACHED' });
    await request('PUT', '/api/v1/ai/settings', auth, { dailyTokenLimit: 2000 });
    await expect(
      ai.generate(auth.user.id, {
        feature: 'limits-e2e',
        messages: [{ role: 'user', content: 'short' }],
      }),
    ).resolves.toMatchObject({ text: 'OK' });
    const limits = await request('GET', '/api/v1/ai/limits', auth).then((response) =>
      response.json<{
        account: { requestsPerMinute: { used: number; resetsInSeconds: number } };
      }>(),
    );
    expect(limits.account.requestsPerMinute.used).toBe(2);
    expect(limits.account.requestsPerMinute.resetsInSeconds).toBeGreaterThan(0);
  });

  it('cascades account settings with user deletion and rejects a bad database range', async () => {
    const auth = await login('cascade@example.com');
    await request('PUT', '/api/v1/ai/settings', auth, { dailyTokenLimit: 12000 });
    expect(await prisma.aiUserSettings.count({ where: { userId: auth.user.id } })).toBe(1);
    await prisma.aiUserSettings.delete({ where: { userId: auth.user.id } });
    await expect(
      prisma.aiUserSettings.create({ data: { userId: auth.user.id, dailyTokenLimit: 999 } }),
    ).rejects.toBeDefined();
    await prisma.user.delete({ where: { id: auth.user.id } });
    expect(await prisma.aiUserSettings.count({ where: { userId: auth.user.id } })).toBe(0);
  });
});
