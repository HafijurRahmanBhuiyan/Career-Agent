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

  it.each([
    ['gemini-3.8-flash', { thinkingLevel: 'low' }],
    ['gemini-2.5-flash-lite', { thinkingBudget: 1024 }],
  ])('adds only the documented low-thinking config for %s', async (model, thinkingConfig) => {
    const body = await captureProviderBody({
      kind: AiProviderKind.GOOGLE_GEMINI,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model,
      reasoningEffort: 'low',
    });
    expect(body).toHaveProperty('generationConfig.thinkingConfig', thinkingConfig);
  });

  it.each(['gemini-3.1-flash-lite-image', 'gemini-2.5-pro', 'gemini-unknown'])(
    'omits thinking config for unsupported Gemini model %s',
    async (model) => {
      const body = await captureProviderBody({
        kind: AiProviderKind.GOOGLE_GEMINI,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model,
        reasoningEffort: 'low',
      });
      expect(body.generationConfig).not.toHaveProperty('thinkingConfig');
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

describe('JSON mode request shaping', () => {
  it('adds OpenAI-compatible json_object only on verified hosts/models', async () => {
    for (const { baseUrl, model } of [
      { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol' },
      { baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
      { baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b' },
      { baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
      { baseUrl: 'https://api.cerebras.ai/v1', model: 'qwen-3.8-27b' },
    ]) {
      const body = await captureProviderBody({
        kind: AiProviderKind.OPENAI,
        baseUrl,
        model,
        jsonMode: true,
      });
      expect(body.response_format).toEqual({ type: 'json_object' });
    }

    const unverifiedGroq = await captureProviderBody({
      kind: AiProviderKind.GROQ,
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      jsonMode: true,
    });
    expect(unverifiedGroq).not.toHaveProperty('response_format');
  });

  it('does not add json_object for custom or openrouter-style hosts', async () => {
    for (const baseUrl of ['https://openrouter.ai/api/v1', 'https://example.test/v1']) {
      const body = await captureProviderBody({
        kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
        baseUrl,
        model: 'some-model',
        jsonMode: true,
      });
      expect(body).not.toHaveProperty('response_format');
    }
  });

  it('sets Gemini responseMimeType without removing thinking config', async () => {
    const body = await captureProviderBody({
      kind: AiProviderKind.GOOGLE_GEMINI,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-3.5-flash-lite',
      jsonMode: true,
      reasoningEffort: 'low',
    });
    expect(body).toHaveProperty('generationConfig.responseMimeType', 'application/json');
    expect(body).toHaveProperty('generationConfig.thinkingConfig', { thinkingLevel: 'low' });
  });
});

describe('streaming adapters', () => {
  it('streams OpenAI-compatible deltas, [DONE], and final usage', async () => {
    const captured = await captureStreamingProvider(
      {
        kind: AiProviderKind.OPENAI,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-test',
        jsonMode: true,
      },
      [
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n',
      ],
    );
    expect(captured.requestBody).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      response_format: { type: 'json_object' },
    });
    expect(captured.deltas).toEqual(['Hello ', 'world']);
    expect(captured.result).toEqual({
      text: 'Hello world',
      inputTokens: 11,
      outputTokens: 4,
      finishReason: 'stop',
    });
  });

  it('omits stream_options on Cerebras and skips json_object while streaming', async () => {
    const captured = await captureStreamingProvider(
      {
        kind: AiProviderKind.CEREBRAS,
        baseUrl: 'https://api.cerebras.ai/v1',
        model: 'qwen-3.8-27b',
        jsonMode: true,
      },
      ['data: {"choices":[{"delta":{"content":"Cerebras answer"}}]}\n\n', 'data: [DONE]\n\n'],
    );
    expect(captured.requestBody.stream).toBe(true);
    expect(captured.requestBody).not.toHaveProperty('stream_options');
    expect(captured.requestBody).not.toHaveProperty('response_format');
    expect(captured.deltas).toEqual(['Cerebras answer']);
    expect(captured.result.text).toBe('Cerebras answer');
    expect(captured.result.inputTokens).toBeUndefined();
  });

  it('streams Gemini SSE frames with usageMetadata and finishReason', async () => {
    const captured = await captureStreamingProvider(
      {
        kind: AiProviderKind.GOOGLE_GEMINI,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-3.5-flash',
        jsonMode: true,
      },
      [
        'data: {"candidates":[{"content":{"parts":[{"text":"Hi "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"there"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3}}\n\n',
      ],
    );
    expect(captured.url.pathname).toContain(':streamGenerateContent');
    expect(captured.url.search).toBe('?alt=sse');
    expect(captured.requestBody).toHaveProperty(
      'generationConfig.responseMimeType',
      'application/json',
    );
    expect(captured.deltas).toEqual(['Hi ', 'there']);
    expect(captured.result).toEqual({
      text: 'Hi there',
      inputTokens: 5,
      outputTokens: 3,
      finishReason: 'STOP',
    });
  });
});

describe('LlmProviderFactory Groq reasoning effort', () => {
  it('adds low reasoning effort only for Groq GPT-OSS requests on the exact Groq host', async () => {
    const groq = await captureProviderBody({
      kind: AiProviderKind.GROQ,
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b',
      reasoningEffort: 'low',
    });
    expect(groq).toHaveProperty('reasoning_effort', 'low');

    const otherHost = await captureProviderBody({
      kind: AiProviderKind.GROQ,
      baseUrl: 'https://api.groq.com.evil.example/openai/v1',
      model: 'openai/gpt-oss-120b',
      reasoningEffort: 'low',
    });
    expect(otherHost).not.toHaveProperty('reasoning_effort');

    const otherModel = await captureProviderBody({
      kind: AiProviderKind.GROQ,
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      reasoningEffort: 'low',
    });
    expect(otherModel).not.toHaveProperty('reasoning_effort');

    const unverifiedGptOssVariant = await captureProviderBody({
      kind: AiProviderKind.GROQ,
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-safeguard-20b',
      reasoningEffort: 'low',
    });
    expect(unverifiedGptOssVariant).not.toHaveProperty('reasoning_effort');

    const otherProvider = await captureProviderBody({
      kind: AiProviderKind.OPENAI,
      baseUrl: 'https://api.openai.com/v1',
      model: 'openai/gpt-oss-120b',
      reasoningEffort: 'low',
    });
    expect(otherProvider).not.toHaveProperty('reasoning_effort');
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

async function captureProviderBody(input: {
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  reasoningEffort?: 'low' | 'default';
  jsonMode?: boolean;
}): Promise<Record<string, unknown>> {
  let requestBody: Record<string, unknown> | undefined;
  const fetch = jest.fn((_url: string | URL, init?: RequestInit): Promise<Response> => {
    if (typeof init?.body !== 'string') throw new Error('Fake request body was not JSON text');
    requestBody = JSON.parse(init.body) as Record<string, unknown>;
    return Promise.resolve(
      new Response(
        JSON.stringify({
          id: 'fake-completion',
          object: 'chat.completion',
          created: 1,
          model: input.model,
          choices: [
            { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
    ENCRYPTION_KEY_ID: 'test',
  });
  const network = new AiNetworkService(
    { config } as AppConfigService,
    () => Promise.resolve([{ address: '8.8.8.8', family: 4 }]),
    fetch as never,
  );
  const provider = new LlmProviderFactory(network).create(
    { id: 'test-provider', ...input },
    'test-key',
  );
  await provider.generate({
    ...callInput(),
    model: input.model,
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    ...(input.jsonMode === undefined ? {} : { jsonMode: input.jsonMode }),
  });
  if (!requestBody) throw new Error('Fake provider request was not captured');
  return requestBody;
}

async function captureStreamingProvider(
  input: {
    kind: AiProviderKind;
    baseUrl: string;
    model: string;
    jsonMode?: boolean;
  },
  frames: string[],
): Promise<{
  url: URL;
  requestBody: Record<string, unknown>;
  deltas: string[];
  result: Awaited<ReturnType<ReturnType<LlmProviderFactory['create']>['generate']>>;
}> {
  let url: URL | undefined;
  let requestBody: Record<string, unknown> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  const fetch = jest.fn((target: string | URL, init?: RequestInit): Promise<Response> => {
    url = new URL(typeof target === 'string' ? target : target.toString());
    if (typeof init?.body !== 'string') throw new Error('Fake request body was not JSON text');
    requestBody = JSON.parse(init.body) as Record<string, unknown>;
    return Promise.resolve(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
    ENCRYPTION_KEY_ID: 'test',
  });
  const network = new AiNetworkService(
    { config } as AppConfigService,
    () => Promise.resolve([{ address: '8.8.8.8', family: 4 }]),
    fetch as never,
  );
  const provider = new LlmProviderFactory(network).create(
    { id: 'stream-test-provider', ...input },
    'test-key',
  );
  const deltas: string[] = [];
  const result = await provider.generate({
    ...callInput(),
    model: input.model,
    ...(input.jsonMode === undefined ? {} : { jsonMode: input.jsonMode }),
    onDelta: (text) => deltas.push(text),
  });
  if (!url || !requestBody) throw new Error('Fake streaming request was not captured');
  return { url, requestBody, deltas, result };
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
