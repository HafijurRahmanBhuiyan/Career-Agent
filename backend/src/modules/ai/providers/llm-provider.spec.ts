import { AiProviderKind } from '../../../generated/prisma/client';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AppConfigService } from '../../../config/app-config.service';
import { loadConfig } from '../../../config/config.schema';
import { builtinProvider } from '../ai.catalog';
import { AiNetworkService } from '../net/ai-network.service';
import { LlmProviderFactory } from './llm-provider';
import { mapProviderError } from '../provider-error';

describe('LlmProviderFactory Gemini provider', () => {
  it('keeps the Gemini catalog base URL on the v1beta API', () => {
    expect(builtinProvider(AiProviderKind.GOOGLE_GEMINI)?.baseUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
  });

  it('uses the injected network fetch and leaves globalThis.fetch unchanged', async () => {
    const originalFetch = globalThis.fetch;
    const fetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }],
          usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-ratelimit-limit-requests': '100',
            'x-ratelimit-remaining-requests': '99',
          },
        },
      ),
    );
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
      REDIS_URL: 'redis://127.0.0.1:6379',
      GOOGLE_CLIENT_ID: 'test-client',
      ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
      ENCRYPTION_KEY_ID: 'test',
      AI_ALLOW_PRIVATE_BASE_URLS: 'false',
    });
    const network = new AiNetworkService(
      { config } as AppConfigService,
      () => Promise.resolve([{ address: '8.8.8.8', family: 4 }]),
      fetch,
    );
    const factory = new LlmProviderFactory(network);
    const observedHeaders: Headers[] = [];
    const rateLimitSink = (headers: Headers) => observedHeaders.push(headers);
    expect(globalThis.fetch).toBe(originalFetch);

    const provider = factory.create(
      {
        id: 'gemini-provider',
        kind: AiProviderKind.GOOGLE_GEMINI,
        baseUrl: builtinProvider(AiProviderKind.GOOGLE_GEMINI)!.baseUrl,
        model: 'gemini test/model',
      },
      'gemini-api-key-secret',
      rateLimitSink,
    );
    await expect(
      provider.generate({
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi' },
        ],
        model: 'gemini test/model',
        temperature: 0.2,
        maxTokens: 12,
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ text: 'Gemini answer', inputTokens: 7, outputTokens: 3 });

    expect(globalThis.fetch).toBe(originalFetch);
    expect(observedHeaders).toHaveLength(1);
    expect(observedHeaders[0]?.get('x-ratelimit-remaining-requests')).toBe('99');
    const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname).toBe('/v1beta/models/gemini%20test%2Fmodel:generateContent');
    expect(url.search).toBe('');
    expect(init.headers).toMatchObject({ 'x-goog-api-key': 'gemini-api-key-secret' });
    expect(JSON.parse(init.body as string)).toEqual({
      systemInstruction: { parts: [{ text: 'Be concise.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi' }] },
      ],
      generationConfig: { temperature: 0.2, maxOutputTokens: 12 },
    });
  });

  it('passes response headers to the sink when an adapter receives HTTP 429', async () => {
    const fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: {} }), {
        status: 429,
        headers: { 'retry-after': '12' },
      }),
    );
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
      REDIS_URL: 'redis://127.0.0.1:6379',
      GOOGLE_CLIENT_ID: 'test-client',
      ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
      ENCRYPTION_KEY_ID: 'test',
      AI_ALLOW_PRIVATE_BASE_URLS: 'false',
    });
    const network = new AiNetworkService(
      { config } as AppConfigService,
      () => Promise.resolve([{ address: '8.8.8.8', family: 4 }]),
      fetch,
    );
    const observedHeaders: Headers[] = [];
    const sink = (headers: Headers) => observedHeaders.push(headers);
    const provider = new LlmProviderFactory(network).create(
      {
        id: 'gemini-rate-provider',
        kind: AiProviderKind.GOOGLE_GEMINI,
        baseUrl: builtinProvider(AiProviderKind.GOOGLE_GEMINI)!.baseUrl,
        model: 'gemini-test',
      },
      'test-key',
      sink,
    );
    await expect(provider.generate({ ...callInput(), model: 'gemini-test' })).rejects.toMatchObject(
      { code: 'RATE_LIMITED' },
    );
    expect(observedHeaders).toHaveLength(1);
    expect(observedHeaders[0]?.get('retry-after')).toBe('12');
  });
});

describe('provider adapters against local provider-shaped endpoints', () => {
  it.each([
    [
      AiProviderKind.GROQ,
      {
        choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 9, completion_tokens: 12 },
      },
      'length',
    ],
    [
      AiProviderKind.ANTHROPIC,
      {
        content: [{ type: 'text', text: '{}' }],
        stop_reason: 'max_tokens',
        usage: { input_tokens: 9, output_tokens: 12 },
      },
      'max_tokens',
    ],
    [
      AiProviderKind.GOOGLE_GEMINI,
      {
        candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 12 },
      },
      'MAX_TOKENS',
    ],
  ])('carries finish reason and output token count for %s', async (kind, body, finishReason) => {
    await withLocalResponse(200, body, async (baseUrl) => {
      const provider = localFactory().create(
        {
          id: 'finish-reason-provider',
          kind,
          baseUrl: kind === AiProviderKind.GOOGLE_GEMINI ? `${baseUrl}/v1beta` : baseUrl,
          model: null,
        },
        'test-key',
      );
      await expect(provider.generate(callInput())).resolves.toMatchObject({
        text: '{}',
        outputTokens: 12,
        finishReason,
      });
    });
  });

  it.each([
    [401, { type: 'error', error: { type: 'authentication_error' } }, 'AUTH_FAILED'],
    [404, { type: 'error', error: { type: 'not_found_error' } }, 'MODEL_NOT_FOUND'],
    [429, { type: 'error', error: { type: 'rate_limit_error' } }, 'RATE_LIMITED'],
    [529, { type: 'error', error: { type: 'overloaded_error' } }, 'PROVIDER_ERROR'],
    [400, { type: 'error', error: { type: 'invalid_request_error' } }, 'BAD_REQUEST'],
  ])('maps Anthropic HTTP %s responses', async (status, body, expected) => {
    const result = await callLocalProvider(AiProviderKind.ANTHROPIC, status, body);
    expect(result).toBe(expected);
  });

  it('maps Gemini invalid key, missing model, and quota responses from structured fields', async () => {
    expect(
      await callLocalProvider(AiProviderKind.GOOGLE_GEMINI, 400, {
        error: {
          status: 'INVALID_ARGUMENT',
          details: [{ reason: 'API_KEY_INVALID' }],
        },
      }),
    ).toBe('AUTH_FAILED');
    expect(
      await callLocalProvider(AiProviderKind.GOOGLE_GEMINI, 404, {
        error: { status: 'NOT_FOUND' },
      }),
    ).toBe('MODEL_NOT_FOUND');
    expect(await callLocalProvider(AiProviderKind.GOOGLE_GEMINI, 404, {})).toBe('PROVIDER_ERROR');
    expect(
      await callLocalProvider(AiProviderKind.GOOGLE_GEMINI, 429, {
        error: { status: 'RESOURCE_EXHAUSTED' },
      }),
    ).toBe('QUOTA_EXCEEDED');
  });

  it('maps Gemini 503 UNAVAILABLE responses to PROVIDER_ERROR', async () => {
    expect(
      await callLocalProvider(AiProviderKind.GOOGLE_GEMINI, 503, {
        error: { status: 'UNAVAILABLE' },
      }),
    ).toBe('PROVIDER_ERROR');
  });

  it('maps Mistral tier restrictions from an OpenAI-compatible 403 response', async () => {
    expect(
      await callLocalProvider(AiProviderKind.MISTRAL, 403, {
        type: 'tier_not_allowed',
        code: '1910',
      }),
    ).toBe('MODEL_NOT_ALLOWED');
  });

  it('maps Mistral API-budget 402 responses to QUOTA_EXCEEDED', async () => {
    expect(
      await callLocalProvider(AiProviderKind.MISTRAL, 402, {
        type: 'billing_no_api_budget_configured',
        code: '2314',
      }),
    ).toBe('QUOTA_EXCEEDED');
  });

  it.each(['gemini-3.5-flash', 'models/gemini-3.5-flash', '  models/gemini-3.5-flash  '])(
    'normalizes Gemini model %s, sends the v1beta path and parses token usage',
    async (model) => {
      const request = {
        path: undefined as string | undefined,
        apiKey: undefined as string | undefined,
      };
      await withLocalResponse(
        200,
        {
          candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }],
          usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
        },
        async (baseUrl) => {
          const provider = localFactory().create(
            {
              id: 'gemini',
              kind: AiProviderKind.GOOGLE_GEMINI,
              baseUrl: `${baseUrl}/v1beta`,
              model: null,
            },
            'test-key',
          );
          await expect(provider.generate({ ...callInput(), model })).resolves.toEqual({
            text: 'Gemini answer',
            inputTokens: 7,
            outputTokens: 3,
          });
        },
        (incoming) => {
          request.path = incoming.url;
          const apiKey = incoming.headers['x-goog-api-key'];
          request.apiKey = typeof apiKey === 'string' ? apiKey : undefined;
        },
      );
      expect(request.path).toBe('/v1beta/models/gemini-3.5-flash:generateContent');
      expect(request.apiKey).toBe('test-key');
      expect(request.path).not.toContain('key=');
      expect(request.path).not.toContain('models/models');
    },
  );

  it('carries Gemini HTTP and Google status on mapped provider errors', async () => {
    await withLocalResponse(404, { error: { status: 'NOT_FOUND' } }, async (baseUrl) => {
      const provider = localFactory().create(
        {
          id: 'gemini',
          kind: AiProviderKind.GOOGLE_GEMINI,
          baseUrl: `${baseUrl}/v1beta`,
          model: null,
        },
        'test-key',
      );
      await expect(provider.generate(callInput())).rejects.toMatchObject({
        code: 'MODEL_NOT_FOUND',
        httpStatus: 404,
        providerStatus: 'NOT_FOUND',
      });
    });
  });
});

function callInput() {
  return {
    messages: [{ role: 'user' as const, content: 'hello' }],
    model: 'test-model',
    signal: new AbortController().signal,
  };
}

function localFactory() {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
    ENCRYPTION_KEY_ID: 'test',
    AI_ALLOW_PRIVATE_BASE_URLS: 'true',
  });
  return new LlmProviderFactory(
    new AiNetworkService({ config } as AppConfigService, (hostname) =>
      Promise.resolve([{ address: hostname, family: 4 }]),
    ),
  );
}

async function callLocalProvider(
  kind: AiProviderKind,
  status: number,
  body: unknown,
): Promise<string> {
  return withLocalResponse(status, body, async (baseUrl) => {
    const provider = localFactory().create(
      {
        id: 'local',
        kind,
        baseUrl: kind === AiProviderKind.GOOGLE_GEMINI ? `${baseUrl}/v1beta` : baseUrl,
        model: null,
      },
      'test-key',
    );
    try {
      await provider.generate(callInput());
      return 'SUCCESS';
    } catch (error) {
      return mapProviderError(error);
    }
  });
}

async function withLocalResponse<T>(
  status: number,
  body: unknown,
  callback: (baseUrl: string) => Promise<T>,
  observeRequest?: (request: IncomingMessage) => void,
): Promise<T> {
  const server = createServer((request, response) => {
    observeRequest?.(request);
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
