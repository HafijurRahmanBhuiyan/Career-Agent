import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOpenAI } from '@langchain/openai';
import { AiProviderKind } from '../../../generated/prisma/client';
import { builtinProvider } from '../ai.catalog';
import { normalizeAiModel } from '../ai-model';
import { AiNetworkService } from '../net/ai-network.service';
import { AiProviderError, mapProviderError } from '../provider-error';

export type LlmMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export interface LlmGenerateInput {
  messages: LlmMessage[];
  model: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'default';
  jsonMode?: boolean;
  signal: AbortSignal;
}

export interface LlmGenerateResult {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  finishReason?: string;
}

export interface LlmProvider {
  generate(input: LlmGenerateInput): Promise<LlmGenerateResult>;
}

export type RateLimitSink = (headers: Headers) => void;
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function observedFetch(network: AiNetworkService, sink?: RateLimitSink): FetchLike {
  return async (input, init) => {
    const response = await network.fetch(input, init);
    sink?.(response.headers);
    return response;
  };
}

export interface ProviderConfigForCall {
  id: string;
  kind: AiProviderKind;
  baseUrl: string | null;
  model: string | null;
}

function toMessages(messages: LlmMessage[]): BaseMessage[] {
  return messages.map((message) => {
    if (message.role === 'system') return new SystemMessage(message.content);
    if (message.role === 'assistant') return new AIMessage(message.content);
    return new HumanMessage(message.content);
  });
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw new AiProviderError('UNKNOWN');
  return (content as unknown[]).reduce<string>((text, part) => {
    if (typeof part !== 'object' || part === null || !('text' in part)) return text;
    const partText = (part as { text?: unknown }).text;
    return typeof partText === 'string' ? text + partText : text;
  }, '');
}

function usage(result: {
  usage_metadata?: unknown;
  response_metadata?: unknown;
}): Pick<LlmGenerateResult, 'inputTokens' | 'outputTokens'> {
  const direct = result.usage_metadata as
    { input_tokens?: unknown; output_tokens?: unknown } | undefined;
  if (typeof direct?.input_tokens === 'number' && typeof direct.output_tokens === 'number') {
    return { inputTokens: direct.input_tokens, outputTokens: direct.output_tokens };
  }
  const metadata = result.response_metadata as
    { tokenUsage?: { promptTokens?: unknown; completionTokens?: unknown } } | undefined;
  const prompt = metadata?.tokenUsage?.promptTokens;
  const completion = metadata?.tokenUsage?.completionTokens;
  return {
    ...(typeof prompt === 'number' ? { inputTokens: prompt } : {}),
    ...(typeof completion === 'number' ? { outputTokens: completion } : {}),
  };
}

function metadataReason(
  result: { response_metadata?: unknown },
  field: string,
): string | undefined {
  const metadata = result.response_metadata;
  if (typeof metadata !== 'object' || metadata === null || !(field in metadata)) return undefined;
  const reason = (metadata as Record<string, unknown>)[field];
  return typeof reason === 'string' ? reason : undefined;
}

const ANTHROPIC_ADAPTIVE_ONLY_MODEL_PREFIXES = [
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-fable-5',
  'claude-mythos-5',
  'claude-mythos-preview',
];

const GROQ_GPT_OSS_LOW_REASONING_MODELS = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'];

function anthropicModelSupportsTemperature(model: string): boolean {
  return !ANTHROPIC_ADAPTIVE_ONLY_MODEL_PREFIXES.some((prefix) => model.startsWith(prefix));
}

function supportsOpenAiJsonMode(baseUrl: string, model: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'api.openai.com' || host === 'api.mistral.ai' || host === 'api.cerebras.ai') {
      return true;
    }
    if (host === 'api.groq.com') {
      return GROQ_GPT_OSS_LOW_REASONING_MODELS.includes(model);
    }
    return false;
  } catch {
    return false;
  }
}

class OpenAICompatibleProvider implements LlmProvider {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly network: AiNetworkService,
    private readonly defaultTemperature?: number,
    private readonly rateLimitSink?: RateLimitSink,
    private readonly isGroqHost = false,
  ) {}

  async generate(input: LlmGenerateInput): Promise<LlmGenerateResult> {
    const modelKwargs: Record<string, unknown> = {};
    if (
      this.isGroqHost &&
      input.reasoningEffort === 'low' &&
      GROQ_GPT_OSS_LOW_REASONING_MODELS.includes(input.model)
    ) {
      modelKwargs.reasoning_effort = 'low';
    }
    if (input.jsonMode && supportsOpenAiJsonMode(this.baseUrl, input.model)) {
      modelKwargs.response_format = { type: 'json_object' };
    }
    const model = new ChatOpenAI({
      apiKey: this.apiKey,
      model: input.model,
      temperature: input.temperature ?? this.defaultTemperature ?? 0,
      ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
      ...(Object.keys(modelKwargs).length ? { modelKwargs } : {}),
      maxRetries: 0,
      configuration: {
        baseURL: this.baseUrl,
        fetch: observedFetch(this.network, this.rateLimitSink),
      },
    });
    const result = await model.invoke(toMessages(input.messages), { signal: input.signal });
    return {
      text: resultText(result.content),
      ...usage(result),
      ...(metadataReason(result, 'finish_reason')
        ? { finishReason: metadataReason(result, 'finish_reason') }
        : {}),
    };
  }
}

class AnthropicProvider implements LlmProvider {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly network: AiNetworkService,
    private readonly rateLimitSink?: RateLimitSink,
  ) {}

  async generate(input: LlmGenerateInput): Promise<LlmGenerateResult> {
    const model = new ChatAnthropic({
      apiKey: this.apiKey,
      model: input.model,
      ...(anthropicModelSupportsTemperature(input.model)
        ? { temperature: input.temperature ?? 0 }
        : {}),
      ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
      maxRetries: 0,
      clientOptions: {
        baseURL: this.baseUrl,
        fetch: observedFetch(this.network, this.rateLimitSink),
      },
    });
    const result = await model.invoke(toMessages(input.messages), { signal: input.signal });
    return {
      text: resultText(result.content),
      ...usage(result),
      ...(metadataReason(result, 'stop_reason')
        ? { finishReason: metadataReason(result, 'stop_reason') }
        : {}),
    };
  }
}

class GeminiProvider implements LlmProvider {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly network: AiNetworkService,
    private readonly rateLimitSink?: RateLimitSink,
  ) {}

  async generate(input: LlmGenerateInput): Promise<LlmGenerateResult> {
    const model = normalizeAiModel(input.model);
    const url = new URL(
      `models/${encodeURIComponent(model)}:generateContent`,
      `${this.baseUrl.replace(/\/$/, '')}/`,
    );
    const messages = input.messages.filter((message) => message.role !== 'system');
    const system = input.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n');
    const response = await observedFetch(this.network, this.rateLimitSink)(url, {
      method: 'POST',
      signal: input.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        })),
        generationConfig: {
          temperature: input.temperature ?? 0,
          ...(input.maxTokens === undefined ? {} : { maxOutputTokens: input.maxTokens }),
          ...(input.jsonMode ? { responseMimeType: 'application/json' } : {}),
          ...geminiThinkingConfig(model, input.reasoningEffort),
        },
      }),
    });
    if (!response.ok) {
      let structuredError: unknown;
      try {
        const payload = (await response.json()) as { error?: unknown };
        structuredError = payload.error;
      } catch {
        structuredError = undefined;
      }
      const providerStatus =
        typeof structuredError === 'object' &&
        structuredError !== null &&
        'status' in structuredError &&
        typeof structuredError.status === 'string'
          ? structuredError.status
          : null;
      const mappedCode =
        response.status === 404
          ? providerStatus === 'NOT_FOUND'
            ? 'MODEL_NOT_FOUND'
            : 'PROVIDER_ERROR'
          : mapProviderError({ status: response.status, error: structuredError });
      throw new AiProviderError(mappedCode, undefined, {
        httpStatus: response.status,
        providerStatus,
      });
    }
    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: unknown }> };
        finishReason?: unknown;
      }>;
      usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
    };
    const text = (payload.candidates?.[0]?.content?.parts ?? []).reduce<string>(
      (value, part) => value + (typeof part.text === 'string' ? part.text : ''),
      '',
    );
    const usage = payload.usageMetadata;
    const finishReason = payload.candidates?.[0]?.finishReason;
    return {
      text,
      ...(typeof finishReason === 'string' ? { finishReason } : {}),
      ...(typeof usage?.promptTokenCount === 'number'
        ? { inputTokens: usage.promptTokenCount }
        : {}),
      ...(typeof usage?.candidatesTokenCount === 'number'
        ? { outputTokens: usage.candidatesTokenCount }
        : {}),
    };
  }
}

const GEMINI_3_LOW_THINKING_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
];

function geminiThinkingConfig(
  model: string,
  reasoningEffort: LlmGenerateInput['reasoningEffort'],
): Record<string, unknown> {
  if (reasoningEffort !== 'low') return {};
  if (GEMINI_3_LOW_THINKING_MODELS.includes(model)) {
    return { thinkingConfig: { thinkingLevel: 'low' } };
  }
  if (model === 'gemini-2.5-flash-lite' || model === 'gemini-2.5-flash-lite-preview') {
    return { thinkingConfig: { thinkingBudget: 1024 } };
  }
  return {};
}

export class LlmProviderFactory {
  constructor(private readonly network: AiNetworkService) {}

  create(
    provider: ProviderConfigForCall,
    apiKey: string,
    rateLimitSink?: RateLimitSink,
  ): LlmProvider {
    if (provider.kind === AiProviderKind.ANTHROPIC) {
      return new AnthropicProvider(
        apiKey,
        provider.baseUrl ?? builtinProvider(AiProviderKind.ANTHROPIC)!.baseUrl,
        this.network,
        rateLimitSink,
      );
    }
    if (provider.kind === AiProviderKind.GOOGLE_GEMINI) {
      return new GeminiProvider(
        apiKey,
        provider.baseUrl ?? builtinProvider(AiProviderKind.GOOGLE_GEMINI)!.baseUrl,
        this.network,
        rateLimitSink,
      );
    }
    const baseUrl = provider.baseUrl ?? builtinProvider(provider.kind)?.baseUrl;
    if (baseUrl === undefined) throw new AiProviderError('BLOCKED_URL');
    let isGroqHost = false;
    try {
      isGroqHost = new URL(baseUrl).hostname.toLowerCase() === 'api.groq.com';
    } catch {
      isGroqHost = false;
    }
    return new OpenAICompatibleProvider(
      apiKey,
      baseUrl,
      this.network,
      undefined,
      rateLimitSink,
      isGroqHost,
    );
  }
}
