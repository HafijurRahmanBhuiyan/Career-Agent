import { AiProviderKind, AiProviderStatus } from '../../generated/prisma/client';
import { Logger } from '@nestjs/common';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApiErrorException } from '../../common/api-error.exception';
import { AppConfigService } from '../../config/app-config.service';
import { loadConfig } from '../../config/config.schema';
import { AiService } from './ai.service';
import { builtinProvider } from './ai.catalog';
import { AiNetworkService } from './net/ai-network.service';
import { LlmProviderFactory } from './providers/llm-provider';
import { AiProviderError, mapProviderError } from './provider-error';

const userId = 'user-1';
const input = { feature: 'unit-test', messages: [{ role: 'user' as const, content: 'hello' }] };

function makeService(
  options: {
    providers?: Array<Record<string, unknown>>;
    generate?: (
      id: string,
      signal?: AbortSignal,
      input?: {
        reasoningEffort?: 'low' | 'default';
        jsonMode?: boolean;
        onDelta?: (text: string) => void;
        idleTimeoutMs?: number;
      },
    ) => Promise<{
      text: string;
      inputTokens?: number;
      outputTokens?: number;
      finishReason?: string;
    }>;
    requestLimit?: number;
    dailyTokens?: number;
    maxAttempts?: number;
    requestTimeoutMs?: number;
    totalTimeoutMs?: number;
    nodeEnv?: string;
  } = {},
) {
  const configured = options.providers ?? [
    {
      id: 'provider-a',
      userId,
      kind: AiProviderKind.OPENAI,
      model: 'gpt-test',
      baseUrl: null,
      apiKeyEnc: 'ciphertext',
      priority: 0,
      enabled: true,
    },
  ];
  const updates: Array<Record<string, unknown>> = [];
  const usageRows: Array<Record<string, unknown>> = [];
  const prisma = {
    aiProviderConfig: {
      findMany: jest.fn().mockResolvedValue(configured),
      findFirst: jest.fn().mockResolvedValue(configured[0] ?? null),
      update: jest.fn((args: Record<string, unknown>) => {
        updates.push(args);
        return Promise.resolve(args);
      }),
    },
    aiUsageRecord: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { inputTokens: 0, outputTokens: 0 } }),
      create: jest.fn((args: { data: Record<string, unknown> }) => {
        usageRows.push(args.data);
        return Promise.resolve({});
      }),
    },
    aiUserSettings: { findUnique: jest.fn().mockResolvedValue({ dailyTokenLimit: null }) },
  };
  const encryption = { decrypt: jest.fn().mockReturnValue('secret-key') };
  const factory = {
    create: jest.fn((provider: { id: string }) => ({
      generate: (input: { signal: AbortSignal; reasoningEffort?: 'low' | 'default' }) =>
        options.generate
          ? options.generate(provider.id, input.signal, input)
          : Promise.resolve({
              text: 'answer',
              inputTokens: 3,
              outputTokens: 2,
            }),
    })),
  };
  const config = {
    config: {
      nodeEnv: options.nodeEnv ?? 'test',
      aiRequestsPerMinute: options.requestLimit ?? 20,
      aiDailyTokenLimit: options.dailyTokens ?? 300_000,
      aiDailyTokenLimitMax: 5_000_000,
      aiRequestTimeoutMs: options.requestTimeoutMs ?? 30_000,
      aiMaxAttempts: options.maxAttempts ?? 3,
      aiTotalTimeoutMs: options.totalTimeoutMs ?? 60_000,
      aiBatchRequestTimeoutMs: 90_000,
      aiBatchTotalTimeoutMs: 180_000,
    },
  };
  let redisCount = 0;
  const redis = {
    incrementFixedWindow: jest
      .fn()
      .mockImplementation(() => Promise.resolve({ count: ++redisCount, ttl: 60 })),
    setWithTtl: jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
    client: { get: jest.fn().mockResolvedValue(null) },
  };
  const service = new AiService(
    prisma as never,
    encryption as never,
    factory as never,
    config as never,
    redis as never,
  );
  return { service, updates, usageRows, prisma, encryption, factory, redis };
}

async function runAnthropicTestCall(status: number, responseBody: unknown) {
  let requestPath: string | undefined;
  let requestBody: Record<string, unknown> | undefined;
  let requestCount = 0;
  const server = createServer((request, response) => {
    requestCount += 1;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requestPath = request.url;
      requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(responseBody));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const providerConfig = {
    id: 'anthropic-provider',
    userId,
    kind: AiProviderKind.ANTHROPIC,
    baseUrl: `http://127.0.0.1:${port}`,
    model: builtinProvider(AiProviderKind.ANTHROPIC)!.defaultModel,
    apiKeyEnc: 'ciphertext-test-only',
  };
  const prisma = {
    aiProviderConfig: {
      findFirst: jest.fn().mockResolvedValue(providerConfig),
      update: jest.fn().mockResolvedValue({}),
    },
    aiUsageRecord: { create: jest.fn().mockResolvedValue({}) },
  };
  const encryption = { decrypt: jest.fn().mockReturnValue('local-test-key') };
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
    ENCRYPTION_KEY_ID: 'test',
    AI_ALLOW_PRIVATE_BASE_URLS: 'true',
  });
  const ai = new AiService(
    prisma as never,
    encryption as never,
    new LlmProviderFactory(new AiNetworkService({ config } as AppConfigService)),
    { config } as AppConfigService,
    {
      setWithTtl: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
      incrementFixedWindow: jest.fn().mockResolvedValue({ count: 1, ttl: 60 }),
    } as never,
  );

  try {
    const result = await ai.testProvider(userId, providerConfig.id, 'anthropic-test-request');
    return { result, requestPath, requestBody, requestCount };
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

describe('AiService', () => {
  it('reports whether the user has an enabled provider key', async () => {
    const configured = makeService();
    const missing = makeService({ providers: [] });
    await expect(configured.service.hasUsableProvider(userId)).resolves.toBe(true);
    await expect(missing.service.hasUsableProvider(userId)).resolves.toBe(false);
    expect(configured.prisma.aiProviderConfig.findFirst).toHaveBeenCalledWith({
      where: { userId, enabled: true, apiKeyEnc: { not: null } },
      select: { id: true },
    });
  });

  it('tries enabled keyed providers in priority order, falls through, and writes one content-free usage row per attempt', async () => {
    const { service, updates, usageRows, factory, prisma } = makeService({
      providers: [
        {
          id: 'first',
          userId,
          kind: AiProviderKind.OPENAI,
          model: 'first-model',
          baseUrl: null,
          apiKeyEnc: 'ciphertext-1',
          priority: 0,
          enabled: true,
        },
        {
          id: 'second',
          userId,
          kind: AiProviderKind.GROQ,
          model: 'second-model',
          baseUrl: null,
          apiKeyEnc: 'ciphertext-2',
          priority: 1,
          enabled: true,
        },
      ],
      generate: (id) =>
        id === 'first'
          ? Promise.reject(new AiProviderError('RATE_LIMITED'))
          : Promise.resolve({
              text: 'answer',
              inputTokens: 4,
              outputTokens: 2,
              finishReason: 'stop',
            }),
    });

    await expect(service.generate(userId, input)).resolves.toEqual({
      text: 'answer',
      inputTokens: 4,
      outputTokens: 2,
      finishReason: 'stop',
      providerKind: AiProviderKind.GROQ,
      model: 'second-model',
    });
    expect(factory.create.mock.calls.map(([provider]) => provider.id)).toEqual(['first', 'second']);
    expect(prisma.aiProviderConfig.findMany).toHaveBeenCalledWith({
      where: { userId, enabled: true, apiKeyEnc: { not: null } },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    });
    expect(updates[0]).toMatchObject({
      data: { status: AiProviderStatus.ERROR, lastErrorCode: 'RATE_LIMITED' },
    });
    expect(updates[1]).toMatchObject({
      data: { status: AiProviderStatus.OK, lastErrorCode: null },
    });
    expect(usageRows).toHaveLength(2);
    expect(usageRows.map((row) => row.errorCode)).toEqual(['RATE_LIMITED', null]);
    expect(JSON.stringify(usageRows)).not.toMatch(/hello|answer|secret-key|ciphertext/);
  });

  it('returns AI_UNAVAILABLE with provider codes only when all candidates fail', async () => {
    const { service } = makeService({
      generate: () => Promise.reject(new Error('raw provider response contains private details')),
    });
    let caught: unknown;
    try {
      await service.generate(userId, input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiErrorException);
    expect(caught).toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(JSON.stringify((caught as ApiErrorException).details)).toContain('UNKNOWN');
    expect(JSON.stringify(caught)).not.toContain('private details');

    const authFailure = makeService({
      generate: () => Promise.reject(new AiProviderError('AUTH_FAILED')),
    });
    await expect(authFailure.service.generate(userId, input)).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
    });
    expect(authFailure.updates[0]).toMatchObject({
      data: { status: AiProviderStatus.ERROR, lastErrorCode: 'AUTH_FAILED' },
    });
  });

  it('records quota failures and falls through while marking the exhausted provider ERROR', async () => {
    const providers = ['quota', 'backup'].map((id, priority) => ({
      id,
      userId,
      kind: AiProviderKind.OPENAI,
      model: `${id}-model`,
      baseUrl: null,
      apiKeyEnc: `ciphertext-${id}`,
      priority,
      enabled: true,
    }));
    const { service, updates, usageRows, factory } = makeService({
      providers,
      generate: (id) =>
        id === 'quota'
          ? Promise.reject(new AiProviderError('QUOTA_EXCEEDED'))
          : Promise.resolve({ text: 'backup answer', inputTokens: 2, outputTokens: 1 }),
    });

    await expect(service.generate(userId, input)).resolves.toMatchObject({ text: 'backup answer' });
    expect(factory.create.mock.calls.map(([provider]) => provider.id)).toEqual(['quota', 'backup']);
    expect(updates[0]).toMatchObject({
      data: { status: AiProviderStatus.ERROR, lastErrorCode: 'QUOTA_EXCEEDED' },
    });
    expect(usageRows.map(({ success, errorCode }) => ({ success, errorCode }))).toEqual([
      { success: false, errorCode: 'QUOTA_EXCEEDED' },
      { success: true, errorCode: null },
    ]);
  });

  it('records model plan failures and falls through while marking the provider ERROR', async () => {
    const providers = ['restricted', 'backup'].map((id, priority) => ({
      id,
      userId,
      kind: AiProviderKind.MISTRAL,
      model: `${id}-model`,
      baseUrl: null,
      apiKeyEnc: `ciphertext-${id}`,
      priority,
      enabled: true,
    }));
    const { service, updates, usageRows, factory } = makeService({
      providers,
      generate: (id) =>
        id === 'restricted'
          ? Promise.reject(new AiProviderError('MODEL_NOT_ALLOWED'))
          : Promise.resolve({ text: 'backup answer', inputTokens: 2, outputTokens: 1 }),
    });

    await expect(service.generate(userId, input)).resolves.toMatchObject({ text: 'backup answer' });
    expect(factory.create.mock.calls.map(([provider]) => provider.id)).toEqual([
      'restricted',
      'backup',
    ]);
    expect(updates[0]).toMatchObject({
      data: { status: AiProviderStatus.ERROR, lastErrorCode: 'MODEL_NOT_ALLOWED' },
    });
    expect(usageRows.map(({ success, errorCode }) => ({ success, errorCode }))).toEqual([
      { success: false, errorCode: 'MODEL_NOT_ALLOWED' },
      { success: true, errorCode: null },
    ]);
  });

  it('falls through after Gemini reports 503 UNAVAILABLE', async () => {
    const providers = ['gemini', 'backup'].map((id, priority) => ({
      id,
      userId,
      kind: id === 'gemini' ? AiProviderKind.GOOGLE_GEMINI : AiProviderKind.OPENAI,
      model: `${id}-model`,
      baseUrl: null,
      apiKeyEnc: `ciphertext-${id}`,
      priority,
      enabled: true,
    }));
    const mappedFailure = mapProviderError({
      status: 503,
      error: { status: 'UNAVAILABLE' },
    });
    const { service, factory, updates, usageRows } = makeService({
      providers,
      generate: (id) =>
        id === 'gemini'
          ? Promise.reject(new AiProviderError(mappedFailure))
          : Promise.resolve({ text: 'backup answer', inputTokens: 2, outputTokens: 1 }),
    });

    expect(mappedFailure).toBe('PROVIDER_ERROR');
    await expect(service.generate(userId, input)).resolves.toMatchObject({ text: 'backup answer' });
    expect(factory.create.mock.calls.map(([provider]) => provider.id)).toEqual([
      'gemini',
      'backup',
    ]);
    expect(updates[0]).toMatchObject({
      data: { status: AiProviderStatus.ERROR, lastErrorCode: 'PROVIDER_ERROR' },
    });
    expect(usageRows.map(({ success, errorCode }) => ({ success, errorCode }))).toEqual([
      { success: false, errorCode: 'PROVIDER_ERROR' },
      { success: true, errorCode: null },
    ]);
  });

  it('logs structured provider diagnostics without logging API keys or provider messages', async () => {
    const hiddenKeyText = 'private-key-marker';
    const cause = Object.assign(
      new Error(`provider error text at https://provider.test/path?key=${hiddenKeyText}`),
      {
        code: 'NOT_FOUND',
      },
    );
    const providerError = new AiProviderError('MODEL_NOT_FOUND', cause, {
      httpStatus: 404,
      providerStatus: 'NOT_FOUND',
    });
    const { service } = makeService({
      generate: () => Promise.reject(providerError),
    });
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      await expect(
        service.generate(userId, { ...input, requestId: 'request-provider-failure' }),
      ).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0]?.[0]).toEqual({
        providerKind: AiProviderKind.OPENAI,
        errorCode: 'MODEL_NOT_FOUND',
        causeName: 'Error',
        causeCode: 'NOT_FOUND',
        httpStatus: 404,
        providerStatus: 'NOT_FOUND',
        requestId: 'request-provider-failure',
      });
      const serializedWarning = JSON.stringify(warning.mock.calls);
      expect(serializedWarning).not.toContain(hiddenKeyText);
      expect(serializedWarning).not.toContain('?key=');
      expect(serializedWarning).not.toContain('provider error text');
    } finally {
      warning.mockRestore();
    }
  });

  it('retries once without json mode on HTTP 400 and remembers unsupported mode in redis', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { service, redis, factory } = makeService({
      providers: [
        {
          id: 'provider-a',
          userId,
          kind: AiProviderKind.OPENAI,
          model: 'gpt-test',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyEnc: 'ciphertext',
          priority: 0,
          enabled: true,
        },
      ],
      generate: (_id, _signal, request) => {
        calls.push(request as unknown as Record<string, unknown>);
        if (calls.length === 1) {
          return Promise.reject(new AiProviderError('BAD_REQUEST', undefined, { httpStatus: 400 }));
        }
        return Promise.resolve({
          text: '{"type":"final","answer":"ok","actions":[]}',
          inputTokens: 1,
          outputTokens: 1,
        });
      },
    });
    await expect(
      service.generate(userId, { ...input, jsonMode: true, feature: 'assistant' }),
    ).resolves.toMatchObject({ text: '{"type":"final","answer":"ok","actions":[]}' });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ jsonMode: true });
    expect(calls[1]?.jsonMode).not.toBe(true);
    expect(redis.setWithTtl).toHaveBeenCalledWith(
      expect.stringContaining('ai:json-mode-unsupported:provider-a:gpt-test'),
      '1',
      3600,
    );
    expect(factory.create).toHaveBeenCalledTimes(1);
  });

  it('streams deltas and writes one usage row with estimated tokens when the stream omits usage', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const { service, usageRows } = makeService({
      generate: (_id, _signal, request) => {
        requests.push(request as unknown as Record<string, unknown>);
        request?.onDelta?.('Hello ');
        request?.onDelta?.('world');
        return Promise.resolve({ text: 'Hello world' });
      },
    });
    const deltas: string[] = [];
    const result = await service.generate(userId, {
      ...input,
      feature: 'assistant',
      onDelta: (text) => deltas.push(text),
      streamIdleTimeoutMs: 8_000,
    });
    expect(result.text).toBe('Hello world');
    expect(deltas).toEqual(['Hello ', 'world']);
    expect(requests[0]).toMatchObject({ idleTimeoutMs: 10_000 });
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]).toMatchObject({
      inputTokens: 2,
      outputTokens: 3,
      tokensEstimated: true,
      success: true,
    });
  });

  it('calls onReset before a json mode 400 retry and only after emitted text', async () => {
    const resets: string[] = [];
    const deltas: string[] = [];
    let calls = 0;
    const { service } = makeService({
      generate: (_id, _signal, request) => {
        calls += 1;
        if (calls === 1) {
          request?.onDelta?.('partial');
          return Promise.reject(new AiProviderError('BAD_REQUEST', undefined, { httpStatus: 400 }));
        }
        request?.onDelta?.('final');
        return Promise.resolve({ text: 'final', inputTokens: 1, outputTokens: 1 });
      },
    });
    await service.generate(userId, {
      ...input,
      feature: 'assistant',
      jsonMode: true,
      onDelta: (text) => deltas.push(text),
      onReset: () => resets.push('reset'),
    });
    expect(calls).toBe(2);
    expect(deltas).toEqual(['partial', 'final']);
    expect(resets).toEqual(['reset']);
  });

  it('skips json mode when redis remembers it is unsupported', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { service, redis } = makeService({
      generate: (_id, _signal, request) => {
        calls.push(request as unknown as Record<string, unknown>);
        return Promise.resolve({ text: 'ok', inputTokens: 1, outputTokens: 1 });
      },
    });
    redis.client.get.mockResolvedValueOnce('1');
    await service.generate(userId, { ...input, jsonMode: true });
    expect(calls[0]?.jsonMode).not.toBe(true);
  });

  it('logs only local stack frames for UNKNOWN errors in development', async () => {
    const longToken = 'long-token-that-must-be-redacted-123456';
    const error = new Error(`diagnostic secret-key ${longToken}${' detail'.repeat(60)}`);
    const { service } = makeService({
      nodeEnv: 'development',
      generate: () => Promise.reject(error),
    });
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      await expect(service.generate(userId, input)).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
      });
      const logged = warning.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(logged).not.toHaveProperty('debugMessage');
      expect((logged.debugStack as string[]).length).toBeGreaterThan(0);
      expect((logged.debugStack as string[]).length).toBeLessThanOrEqual(3);
      expect((logged.debugStack as string[]).every((frame) => /^[^/\\]+:\d+$/.test(frame))).toBe(
        true,
      );
      expect(JSON.stringify(logged)).not.toContain('/Users/');
      expect(JSON.stringify(logged)).not.toContain(longToken);
      expect(JSON.stringify(logged)).not.toContain('diagnostic secret-key');
    } finally {
      warning.mockRestore();
    }
  });

  it.each([
    ['production', 'UNKNOWN', new Error('private diagnostic text')],
    ['test', 'UNKNOWN', new Error('private diagnostic text')],
    ['development', 'NETWORK', new AiProviderError('NETWORK')],
  ] as const)(
    'does not add debug diagnostics in %s mode for %s errors',
    async (nodeEnv, expectedCode, error) => {
      const { service } = makeService({
        nodeEnv,
        generate: () => Promise.reject(error),
      });
      const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      try {
        await expect(service.generate(userId, input)).rejects.toMatchObject({
          code: 'AI_UNAVAILABLE',
        });
        const logged = warning.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(logged.errorCode).toBe(expectedCode);
        expect(logged).not.toHaveProperty('debugMessage');
        expect(logged).not.toHaveProperty('debugStack');
      } finally {
        warning.mockRestore();
      }
    },
  );

  it('returns a provider result when successful usage bookkeeping fails without trying a fallback', async () => {
    const providers = ['first', 'second'].map((id, priority) => ({
      id,
      userId,
      kind: AiProviderKind.OPENAI,
      model: `${id}-model`,
      baseUrl: null,
      apiKeyEnc: `ciphertext-${id}`,
      priority,
      enabled: true,
    }));
    const { service, factory, prisma } = makeService({ providers });
    prisma.aiUsageRecord.create.mockRejectedValue(new Error('private db failure details'));
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      await expect(
        service.generate(userId, { ...input, requestId: 'request-123' }),
      ).resolves.toEqual({
        text: 'answer',
        inputTokens: 3,
        outputTokens: 2,
        providerKind: AiProviderKind.OPENAI,
        model: 'first-model',
      });
      expect(factory.create).toHaveBeenCalledTimes(1);
      expect(prisma.aiProviderConfig.update).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith('AI success bookkeeping failed requestId=request-123');
      expect(warning.mock.calls.flat().join(' ')).not.toContain('private db failure details');
    } finally {
      warning.mockRestore();
    }
  });

  it.each(['PROVIDER_ERROR', 'TIMEOUT', 'NETWORK'] as const)(
    'falls through after %s provider failures',
    async (failureCode) => {
      const providers = ['first', 'second'].map((id, priority) => ({
        id,
        userId,
        kind: AiProviderKind.OPENAI,
        model: `${id}-model`,
        baseUrl: null,
        apiKeyEnc: `ciphertext-${id}`,
        priority,
        enabled: true,
      }));
      const { service, usageRows } = makeService({
        providers,
        generate: (id) =>
          id === 'first'
            ? Promise.reject(new AiProviderError(failureCode))
            : Promise.resolve({ text: 'answer' }),
      });
      await expect(service.generate(userId, input)).resolves.toMatchObject({ text: 'answer' });
      expect(usageRows.map((row) => row.errorCode)).toEqual([failureCode, null]);
    },
  );

  it('enforces per-minute and daily token limits before calling a provider', async () => {
    const perMinute = makeService({ requestLimit: 1 });
    await perMinute.service.generate(userId, input);
    await expect(perMinute.service.generate(userId, input)).rejects.toMatchObject({
      code: 'AI_LIMIT_REACHED',
      status: 429,
    });
    expect(perMinute.factory.create).toHaveBeenCalledTimes(1);

    const daily = makeService({ dailyTokens: 1000 });
    daily.prisma.aiUsageRecord.aggregate.mockResolvedValue({
      _sum: { inputTokens: 700, outputTokens: 300 },
    });
    await expect(daily.service.generate(userId, input)).rejects.toMatchObject({
      code: 'AI_LIMIT_REACHED',
      status: 429,
    });
    expect(daily.factory.create).not.toHaveBeenCalled();
  });

  it('does not count failed provider attempts toward the daily token limit', async () => {
    let calls = 0;
    const daily = makeService({
      dailyTokens: 1,
      generate: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new AiProviderError('RATE_LIMITED'))
          : Promise.resolve({ text: 'answer', inputTokens: 1, outputTokens: 1 });
      },
    });
    daily.prisma.aiUsageRecord.aggregate.mockImplementation(
      (args: { where: { success?: boolean } }) => {
        const includedRows = daily.usageRows.filter(
          (row) => args.where.success === undefined || row.success === args.where.success,
        );
        return Promise.resolve({
          _sum: {
            inputTokens: includedRows.reduce((sum, row) => sum + Number(row.inputTokens), 0),
            outputTokens: includedRows.reduce((sum, row) => sum + Number(row.outputTokens), 0),
          },
        });
      },
    );

    await expect(daily.service.generate(userId, input)).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
    });
    expect(daily.usageRows[0]).toMatchObject({ success: false });
    await expect(daily.service.generate(userId, input)).resolves.toMatchObject({ text: 'answer' });
    expect(daily.usageRows.map((row) => row.success)).toEqual([false, true]);
  });

  it('respects the attempt cap and aborts a provider that exceeds the total timeout', async () => {
    const providers = ['a', 'b', 'c'].map((id, priority) => ({
      id,
      userId,
      kind: AiProviderKind.OPENAI,
      model: `${id}-model`,
      baseUrl: null,
      apiKeyEnc: `ciphertext-${id}`,
      priority,
      enabled: true,
    }));
    const capped = makeService({
      providers,
      maxAttempts: 2,
      generate: () => Promise.reject(new AiProviderError('RATE_LIMITED')),
    });
    await expect(capped.service.generate(userId, input)).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
    });
    expect(capped.usageRows).toHaveLength(2);

    const timed = makeService({
      requestTimeoutMs: 1000,
      totalTimeoutMs: 5,
      generate: () => new Promise(() => undefined),
    });
    let caught: unknown;
    try {
      await timed.service.generate(userId, input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(JSON.stringify((caught as ApiErrorException).details)).toContain('TIMEOUT');
    expect(timed.usageRows).toHaveLength(1);
  });

  it('allows a 40-second batch response but keeps interactive requests at 30 seconds', async () => {
    jest.useFakeTimers();
    try {
      const timeoutSpy = jest.spyOn(global, 'setTimeout');
      let batchAbortAt: number | undefined;
      let batchFailure: unknown;
      const delayedProvider = (_id: string, signal?: AbortSignal) =>
        new Promise<{ text: string }>((resolve, reject) => {
          const timer = setTimeout(() => resolve({ text: 'slow answer' }), 40_000);
          signal?.addEventListener(
            'abort',
            () => {
              batchAbortAt = Date.now();
              clearTimeout(timer);
              reject(
                signal.reason instanceof Error ? signal.reason : new Error('Provider aborted'),
              );
            },
            { once: true },
          );
        });
      let batchReasoningEffort: 'low' | 'default' | undefined;
      const batch = makeService({
        generate: (id, signal, call) => {
          batchReasoningEffort = call?.reasoningEffort;
          return delayedProvider(id, signal);
        },
      });
      const batchRequest = batch.service.generate(userId, {
        ...input,
        timeoutMs: 90_000,
        totalTimeoutMs: 180_000,
        reasoningEffort: 'low',
      });
      const batchOutcome = batchRequest.then(
        () => 'success',
        (error: unknown) => {
          batchFailure = error;
          return 'failed';
        },
      );
      let batchOutcomeState: string | undefined;
      void batchOutcome.then((state) => {
        batchOutcomeState = state;
      });
      await jest.advanceTimersByTimeAsync(0);
      expect(timeoutSpy.mock.calls.map(([, delay]) => delay)).toEqual(
        expect.arrayContaining([40_000, 90_000, 180_000]),
      );
      await jest.advanceTimersByTimeAsync(30_000);
      expect(batchAbortAt).toBeUndefined();
      expect(batchOutcomeState).toBeUndefined();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(batchFailure).toBeUndefined();
      await expect(batchRequest).resolves.toMatchObject({ text: 'slow answer' });
      expect(batchReasoningEffort).toBe('low');

      const interactive = makeService({ generate: delayedProvider });
      const interactiveRequest = interactive.service.generate(userId, input);
      const interactiveExpectation = expect(interactiveRequest).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
      });
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(30_000);
      await interactiveExpectation;
      expect(interactive.usageRows[0]).toMatchObject({ errorCode: 'TIMEOUT', success: false });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('AiService Anthropic provider test flow', () => {
  it('sends the exact provider Test request through the real adapter without a local SDK failure', async () => {
    const { result, requestPath, requestBody, requestCount } = await runAnthropicTestCall(200, {
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5',
      content: [{ type: 'text', text: 'OK' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    });

    expect(requestCount).toBe(1);
    expect(requestPath).toBe('/v1/messages');
    expect(requestBody).toMatchObject({
      model: 'claude-sonnet-5',
      max_tokens: 8,
      stream: false,
    });
    expect(requestBody).not.toHaveProperty('temperature');
    expect(result.ok).toBe(true);
  });

  it('maps an Anthropic wrong-key response to AUTH_FAILED after the request reaches the server', async () => {
    const { result, requestPath, requestBody, requestCount } = await runAnthropicTestCall(401, {
      type: 'error',
      error: { type: 'authentication_error' },
    });

    expect(requestCount).toBe(1);
    expect(requestPath).toBe('/v1/messages');
    expect(requestBody).toMatchObject({ max_tokens: 8 });
    expect(requestBody).not.toHaveProperty('temperature');
    expect(result).toMatchObject({ ok: false, errorCode: 'AUTH_FAILED' });
  });
});
