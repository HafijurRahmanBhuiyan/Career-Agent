import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AiProviderKind, UserRole } from '../src/generated/prisma/client';
import { AppConfigService } from '../src/config/app-config.service';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { AiService } from '../src/modules/ai/ai.service';
import { EncryptionService } from '../src/modules/secrets/encryption.service';
import { uuidv7 } from '../src/common/uuidv7';
import { PrismaService } from '../src/prisma/prisma.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('AI provider API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let ai: AiService;
  let encryption: EncryptionService;
  let fakeServer: Server;
  let fakeUrl: string;
  let fakeStatus = 200;
  let fakeError = 'private provider error text';
  let logs: string[];
  let stdoutCapture: ReturnType<typeof captureStdout>;
  const testEncryptionKey = Buffer.alloc(32, 7).toString('base64');
  const oldEncryptionKey = Buffer.alloc(32, 1).toString('base64');

  beforeAll(async () => {
    stdoutCapture = captureStdout();
    logs = stdoutCapture.logs;
    fakeServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (fakeStatus !== 200) {
          response.writeHead(fakeStatus, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { message: fakeError } }));
          return;
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        if (payload.model === 'failing-model') {
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { message: fakeError } }));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 1,
            model: payload.model ?? 'test-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => fakeServer.listen(0, '127.0.0.1', resolve));
    const address = fakeServer.address() as AddressInfo;
    fakeUrl = `http://127.0.0.1:${address.port}/v1`;
    ({ app, config } = await createTestApp({
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      ENCRYPTION_KEYS: JSON.stringify({ test: testEncryptionKey, old: oldEncryptionKey }),
      ENCRYPTION_KEY_ID: 'test',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
    ai = app.get(AiService);
    encryption = app.get(EncryptionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    logs.length = 0;
    fakeStatus = 200;
    fakeError = 'private provider error text';
  });

  afterAll(async () => {
    try {
      await app.close();
      await new Promise<void>((resolve, reject) =>
        fakeServer.close((error) => (error ? reject(error) : resolve())),
      );
    } finally {
      stdoutCapture.restore();
    }
  });

  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `ai-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'ai-e2e',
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

  function customBody(apiKey: string, model = 'test-model') {
    return {
      kind: 'CUSTOM_OPENAI_COMPATIBLE',
      displayName: `Local ${model}`,
      baseUrl: fakeUrl,
      model,
      apiKey,
    };
  }

  function expectStatus(
    response: { statusCode: number; body: string },
    expected: number,
    secrets: string[] = [],
  ) {
    if (response.statusCode !== expected) {
      const safeBody = secrets.reduce(
        (body, secret) => (secret ? body.replaceAll(secret, '[REDACTED]') : body),
        response.body,
      );
      throw new Error(
        `Expected status ${expected}, received ${response.statusCode}; body: ${safeBody}`,
      );
    }
  }

  it('requires sessions and Origin/CSRF and keeps provider keys write-only', async () => {
    const route = '/api/v1/ai/providers';
    const id = '00000000-0000-7000-8000-000000000001';
    const protectedRoutes: Array<['GET' | 'POST' | 'PUT' | 'DELETE', string, unknown?]> = [
      ['GET', route],
      ['POST', route, customBody('test-secret-key')],
      ['PUT', `${route}/order`, { ids: [] }],
      ['PUT', `${route}/${id}`, {}],
      ['DELETE', `${route}/${id}`],
      ['POST', `${route}/${id}/test`, {}],
      ['GET', '/api/v1/ai/usage'],
    ];
    for (const [method, path, payload] of protectedRoutes) {
      expect((await request(method, path, undefined, payload)).statusCode).toBe(401);
    }
    const auth = await login('owner@example.com');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: route,
          headers: { cookie: auth.cookie, origin: config.webOrigin },
          payload: customBody('test-secret-key'),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: route,
          headers: {
            cookie: auth.cookie,
            origin: 'https://bad.example',
            'x-csrf-token': auth.csrf,
          },
          payload: customBody('test-secret-key'),
        })
      ).statusCode,
    ).toBe(403);

    const apiKey = 'test-secret-key';
    const created = await request('POST', route, auth, customBody(apiKey));
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const item = JSON.parse(created.body) as { id: string; hasKey: boolean; keyLast4: string };
    expect(item).toMatchObject({ hasKey: true, keyLast4: apiKey.slice(-4) });
    expect(created.body).not.toContain('test-secret-key');
    const row = await prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: item.id } });
    expect(row.apiKeyEnc).toMatch(/^v1\./);
    expect(row.apiKeyEnc).not.toContain('test-secret-key');
    expect((await request('GET', route, auth)).body).not.toContain('test-secret-key');

    const test = await request('POST', `${route}/${item.id}/test`, auth, {});
    expect(test.statusCode).toBe(200);
    expect(JSON.parse(test.body)).toMatchObject({ ok: true });
    expect(
      await prisma.aiUsageRecord.count({
        where: { userId: auth.user.id, feature: 'provider-test' },
      }),
    ).toBe(1);
    expect(
      await prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: item.id } }),
    ).toMatchObject({ status: 'OK', lastErrorCode: null });

    fakeStatus = 401;
    fakeError = 'test-secret-key and raw fake server error';
    const failed = await request('POST', `${route}/${item.id}/test`, auth, {});
    expect(failed.statusCode).toBe(200);
    expect(failed.body).toContain('AUTH_FAILED');
    expect(failed.body).not.toContain('test-secret-key');
    expect(failed.body).not.toContain('raw fake server error');
    expect(
      await prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: item.id } }),
    ).toMatchObject({ status: 'ERROR', lastErrorCode: 'AUTH_FAILED' });

    const captured = logs.join('');
    expect(captured).not.toContain('test-secret-key');
    expect(captured).not.toContain(auth.csrf);
    expect(captured).not.toContain(auth.cookie.split('=')[1]);
    expect(captured).not.toContain(testEncryptionKey);
    expect(captured).not.toContain(oldEncryptionKey);
  });

  it('falls through provider failures in priority order and stores one content-free usage row per attempt', async () => {
    const auth = await login('fallback@example.com');
    const first = await request('POST', '/api/v1/ai/providers', auth, {
      ...customBody('first-test-key', 'failing-model'),
      displayName: 'First provider',
    });
    const second = await request('POST', '/api/v1/ai/providers', auth, {
      ...customBody('second-test-key'),
      displayName: 'Second provider',
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);

    await expect(
      ai.generate(auth.user.id, {
        feature: 'e2e-router-test',
        messages: [{ role: 'user', content: 'private prompt text' }],
      }),
    ).resolves.toMatchObject({ text: 'OK', inputTokens: 2, outputTokens: 1 });
    const rows = await prisma.aiUsageRecord.findMany({
      where: { userId: auth.user.id, feature: 'e2e-router-test' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.success)).toEqual([false, true]);
    expect(JSON.stringify(rows)).not.toContain('private prompt text');
    expect(JSON.stringify(rows)).not.toContain('OK');
    expect(logs.join('')).not.toContain('first-test-key');
    expect(logs.join('')).not.toContain('second-test-key');
  });

  it('isolates foreign provider records and keeps the encryption context bound to the owner', async () => {
    const owner = await login('owner-isolation@example.com');
    const other = await login('other-isolation@example.com');
    const created = await request(
      'POST',
      '/api/v1/ai/providers',
      owner,
      customBody('owner-key-123'),
    );
    const item = JSON.parse(created.body) as { id: string };
    const row = await prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: item.id } });
    expect((await request('GET', '/api/v1/ai/providers', other)).body).not.toContain(item.id);
    await expect(
      request('PUT', `/api/v1/ai/providers/${item.id}`, other, {
        version: row.version,
        displayName: row.displayName,
        model: row.model,
        enabled: true,
      }),
    ).resolves.toMatchObject({ statusCode: 404 });
    expect((await request('DELETE', `/api/v1/ai/providers/${item.id}`, other)).statusCode).toBe(
      404,
    );
    expect(
      (await request('POST', `/api/v1/ai/providers/${item.id}/test`, other, {})).statusCode,
    ).toBe(404);
    expect(
      (await request('PUT', '/api/v1/ai/providers/order', other, { ids: [item.id] })).statusCode,
    ).toBe(404);
    expect(
      await prisma.aiProviderConfig.count({ where: { id: item.id, userId: owner.user.id } }),
    ).toBe(1);
    const copied = encryption.encrypt(
      encryption.decrypt(row.apiKeyEnc!, `ai-provider-key:${owner.user.id}:${row.id}`),
      `ai-provider-key:${other.user.id}:${row.id}`,
    );
    expect(() => encryption.decrypt(copied, `ai-provider-key:${owner.user.id}:${row.id}`)).toThrow(
      'Unable to decrypt stored value',
    );
  });

  it('orders the exact provider id set and rejects foreign ids and malformed bodies', async () => {
    const auth = await login('ordering@example.com');
    const route = '/api/v1/ai/providers';
    const first = await request('POST', route, auth, {
      ...customBody('first-order-key'),
      displayName: 'First ordered provider',
    });
    const second = await request('POST', route, auth, {
      ...customBody('second-order-key'),
      displayName: 'Second ordered provider',
    });
    expectStatus(first, 201, ['first-order-key']);
    expectStatus(second, 201, ['second-order-key']);
    const firstId = (JSON.parse(first.body) as { id: string }).id;
    const secondId = (JSON.parse(second.body) as { id: string }).id;

    expectStatus(await request('PUT', `${route}/order`, auth, { ids: [secondId, firstId] }), 200);
    const ordered = await prisma.aiProviderConfig.findMany({
      where: { userId: auth.user.id },
      orderBy: { priority: 'asc' },
      select: { id: true },
    });
    expect(ordered.map(({ id }) => id)).toEqual([secondId, firstId]);
    const listed = await request('GET', route, auth);
    expect(
      (JSON.parse(listed.body) as { items: Array<{ id: string }> }).items.map(({ id }) => id),
    ).toEqual([secondId, firstId]);
    expectStatus(await request('PUT', `${route}/order`, auth, { ids: [firstId] }), 400);
    expectStatus(await request('PUT', `${route}/order`, auth, { ids: ['bad-id'] }), 400);
    expectStatus(
      await request('PUT', `${route}/order`, auth, { ids: [secondId, firstId, firstId] }),
      400,
    );
  });

  it('rejects private and HTTP provider URLs when private URLs are disabled', async () => {
    const allowedAuth = await login('private-url-allowed@example.com');
    const allowed = await request(
      'POST',
      '/api/v1/ai/providers',
      allowedAuth,
      customBody('private-url-allowed-key'),
    );
    expectStatus(allowed, 201, ['private-url-allowed-key']);

    const restricted = await createTestApp({
      AI_ALLOW_PRIVATE_BASE_URLS: 'false',
      ENCRYPTION_KEYS: JSON.stringify({ test: testEncryptionKey, old: oldEncryptionKey }),
      ENCRYPTION_KEY_ID: 'test',
    });
    try {
      const restrictedPrisma = restricted.app.get(PrismaService);
      const user = await restrictedPrisma.user.create({
        data: {
          googleSub: 'ai-private-url@example.com',
          email: 'private-url@example.com',
          emailVerified: true,
          name: 'private-url@example.com',
          role: UserRole.USER,
        },
      });
      const session = await restricted.app.get(SessionService).createForUser(user.id, {
        requestId: 'ai-private-url-e2e',
        userAgent: 'jest',
      });
      const auth = {
        cookie: `${sessionCookieName(restricted.config.cookieSecure)}=${session.token}`,
        csrf: session.csrfToken,
      };
      const create = (baseUrl: string) =>
        restricted.app.inject({
          method: 'POST',
          url: '/api/v1/ai/providers',
          headers: {
            cookie: auth.cookie,
            origin: restricted.config.webOrigin,
            'x-csrf-token': auth.csrf,
          },
          payload: { ...customBody('private-url-key-secret'), baseUrl },
        });
      expectStatus(await create(fakeUrl), 400, ['private-url-key-secret']);
      expectStatus(await create('https://127.0.0.1/v1'), 400, ['private-url-key-secret']);
    } finally {
      await restricted.app.close();
    }
  });

  it('cascades provider configurations and usage rows when the owning user is deleted', async () => {
    const auth = await login('cascade@example.com');
    const created = await request(
      'POST',
      '/api/v1/ai/providers',
      auth,
      customBody('cascade-key-secret'),
    );
    expectStatus(created, 201, ['cascade-key-secret']);
    const providerId = (JSON.parse(created.body) as { id: string }).id;
    expectStatus(await request('POST', `/api/v1/ai/providers/${providerId}/test`, auth, {}), 200);
    expect(await prisma.aiProviderConfig.count({ where: { userId: auth.user.id } })).toBe(1);
    expect(await prisma.aiUsageRecord.count({ where: { userId: auth.user.id } })).toBe(1);

    await prisma.user.delete({ where: { id: auth.user.id } });
    expect(await prisma.aiProviderConfig.count({ where: { userId: auth.user.id } })).toBe(0);
    expect(await prisma.aiUsageRecord.count({ where: { userId: auth.user.id } })).toBe(0);
  });

  it('validates provider input, enforces built-in uniqueness, and applies versioned key updates', async () => {
    const auth = await login('validation@example.com');
    const route = '/api/v1/ai/providers';
    const invalidBodies = [
      { ...customBody('test-key-123'), extra: 'rejected' },
      { kind: 'OPENAI' },
      { kind: 'OPENAI', apiKey: 'short' },
      { kind: 'OPENAI', apiKey: 'has whitespace' },
      { kind: 'OPENAI', apiKey: `1234567\u0090` },
      { ...customBody('test-key-123'), kind: 'OPENAI' },
      {
        kind: 'CUSTOM_OPENAI_COMPATIBLE',
        displayName: 'Custom',
        model: 'm',
        apiKey: 'test-key-123',
      },
      { ...customBody('test-key-123'), displayName: 'x'.repeat(81) },
    ];
    for (const body of invalidBodies) {
      expect((await request('POST', route, auth, body)).statusCode).toBe(400);
    }

    const first = await request('POST', route, auth, { kind: 'OPENAI', apiKey: 'first-key-123' });
    expect(first.statusCode).toBe(201);
    const configured = JSON.parse(first.body) as {
      id: string;
      model: string;
      displayName: string;
      version: number;
    };
    expect(configured.displayName).toBe('OpenAI');
    expect(configured.model).toBeTruthy();
    expect(
      (await request('POST', route, auth, { kind: 'OPENAI', apiKey: 'another-key-123' }))
        .statusCode,
    ).toBe(409);

    const namedCustom = await request('POST', route, auth, {
      ...customBody('case-sensitive-first-key'),
      displayName: 'Case Sensitive Provider',
    });
    expectStatus(namedCustom, 201, ['case-sensitive-first-key']);
    const caseCollision = await request('POST', route, auth, {
      ...customBody('case-sensitive-second-key'),
      displayName: 'case sensitive provider',
    });
    expectStatus(caseCollision, 409, ['case-sensitive-second-key']);
    expect(JSON.parse(caseCollision.body)).toMatchObject({ error: { code: 'CONFLICT' } });

    const invalidVersion = await request('PUT', `${route}/${configured.id}`, auth, {
      version: 0,
      displayName: configured.displayName,
      model: configured.model,
      enabled: true,
    });
    expect(invalidVersion.statusCode).toBe(400);
    expect(JSON.parse(invalidVersion.body)).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
    const stale = await request('PUT', `${route}/${configured.id}`, auth, {
      version: configured.version + 1,
      displayName: configured.displayName,
      model: configured.model,
      enabled: true,
    });
    expect(stale.statusCode).toBe(409);
    const kept = await request('PUT', `${route}/${configured.id}`, auth, {
      version: configured.version,
      displayName: configured.displayName,
      model: configured.model,
      enabled: true,
    });
    expect(kept.statusCode).toBe(200);
    const keptRow = await prisma.aiProviderConfig.findUniqueOrThrow({
      where: { id: configured.id },
    });
    expect(
      encryption.decrypt(keptRow.apiKeyEnc!, `ai-provider-key:${auth.user.id}:${configured.id}`),
    ).toBe('first-key-123');

    const replacementKey = 'replacement-key-456';
    const replaced = await request('PUT', `${route}/${configured.id}`, auth, {
      version: keptRow.version,
      displayName: configured.displayName,
      model: configured.model,
      enabled: true,
      apiKey: replacementKey,
    });
    expect(replaced.statusCode).toBe(200);
    expect(JSON.parse(replaced.body)).toMatchObject({
      hasKey: true,
      keyLast4: replacementKey.slice(-4),
    });
    const replacedRow = await prisma.aiProviderConfig.findUniqueOrThrow({
      where: { id: configured.id },
    });
    expect(
      encryption.decrypt(
        replacedRow.apiKeyEnc!,
        `ai-provider-key:${auth.user.id}:${configured.id}`,
      ),
    ).toBe('replacement-key-456');
  });

  it('re-encrypts an existing provider key with the active key when its row is saved', async () => {
    const auth = await login('rotation@example.com');
    const id = uuidv7();
    const context = `ai-provider-key:${auth.user.id}:${id}`;
    const rotationKey = 'rotation-key-secret';
    const oldEncryption = new EncryptionService({
      config: {
        encryptionKeys: { test: testEncryptionKey, old: oldEncryptionKey },
        encryptionKeyId: 'old',
      },
    } as unknown as AppConfigService);
    const oldCiphertext = oldEncryption.encrypt(rotationKey, context);
    await prisma.aiProviderConfig.create({
      data: {
        id,
        userId: auth.user.id,
        kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
        displayName: 'Rotating provider',
        baseUrl: fakeUrl,
        model: 'test-model',
        apiKeyEnc: oldCiphertext,
        keyLast4: rotationKey.slice(-4),
        priority: 0,
      },
    });
    const saved = await request('PUT', `/api/v1/ai/providers/${id}`, auth, {
      version: 1,
      displayName: 'Rotating provider',
      model: 'test-model',
      enabled: true,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain('rotation-key-secret');
    const row = await prisma.aiProviderConfig.findUniqueOrThrow({ where: { id } });
    expect(row.apiKeyEnc).not.toBe(oldCiphertext);
    expect(row.apiKeyEnc).toMatch(/^v1\.test\./);
    expect(encryption.decrypt(row.apiKeyEnc!, context)).toBe(rotationKey);
  });

  it('enforces the 20-provider cap, the provider-test limit, usage totals and deletion', async () => {
    const auth = await login('limits@example.com');
    const route = '/api/v1/ai/providers';
    for (let index = 0; index < 20; index += 1) {
      const apiKey = `test-key-${index}-secret`;
      const created = await request('POST', route, auth, {
        ...customBody(apiKey),
        displayName: `Custom ${index}`,
      });
      expectStatus(created, 201, [apiKey]);
    }
    expect(
      (
        await request('POST', route, auth, {
          ...customBody('twenty-first-key'),
          displayName: 'Custom overflow',
        })
      ).statusCode,
    ).toBe(422);

    const provider = await prisma.aiProviderConfig.findFirstOrThrow({
      where: { userId: auth.user.id },
      orderBy: { priority: 'asc' },
    });
    for (let index = 0; index < 5; index += 1) {
      expect((await request('POST', `${route}/${provider.id}/test`, auth, {})).statusCode).toBe(
        200,
      );
    }
    const sixth = await request('POST', `${route}/${provider.id}/test`, auth, {});
    expect(sixth.statusCode).toBe(429);
    expect(JSON.parse(sixth.body)).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    const usage = await request('GET', '/api/v1/ai/usage', auth);
    expect(usage.headers['cache-control']).toBe('no-store');
    expect((JSON.parse(usage.body) as { today: { requests: number } }).today.requests).toBe(5);

    const deleted = await request('DELETE', `${route}/${provider.id}`, auth);
    expect(deleted.statusCode).toBe(204);
    expect(await prisma.aiProviderConfig.findUnique({ where: { id: provider.id } })).toBeNull();
    expect(
      await prisma.aiUsageRecord.count({
        where: { userId: auth.user.id, providerConfigId: null },
      }),
    ).toBe(5);
  });
});
