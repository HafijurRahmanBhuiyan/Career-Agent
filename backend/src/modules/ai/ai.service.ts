import { Injectable, Logger } from '@nestjs/common';
import { AiProviderKind, AiProviderStatus } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { EncryptionService } from '../secrets/encryption.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CircuitBreaker } from './circuit-breaker';
import { LlmGenerateResult, LlmMessage, LlmProviderFactory } from './providers/llm-provider';
import {
  AiProviderError,
  AiProviderErrorCode,
  mapProviderError,
  providerFailureCause,
} from './provider-error';
import { RedisService } from '../../redis/redis.service';
import { effectiveDailyLimit, parseRateLimitHeaders } from './ai-limits';

export interface AiGenerateInput {
  feature: string;
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  reasoningEffort?: 'low' | 'default';
  jsonMode?: boolean;
  requestId?: string | null;
  onDelta?: (text: string) => void;
  onReset?: () => void;
  streamIdleTimeoutMs?: number;
}

export interface AiGenerateResult extends LlmGenerateResult {
  providerKind: AiProviderKind;
  model: string;
}

interface UsageValues {
  inputTokens: number;
  outputTokens: number;
  tokensEstimated: boolean;
}

function estimateTokens(input: AiGenerateInput, result?: LlmGenerateResult): UsageValues {
  const inputEstimate = Math.ceil(
    input.messages.reduce((sum, message) => sum + message.content.length, 0) / 4,
  );
  const outputEstimate = Math.ceil((result?.text.length ?? 0) / 4);
  const inputTokens = result?.inputTokens ?? inputEstimate;
  const outputTokens = result?.outputTokens ?? outputEstimate;
  return {
    inputTokens,
    outputTokens,
    tokensEstimated: result?.inputTokens === undefined || result.outputTokens === undefined,
  };
}

function aiError(status: number, code: ApiErrorCode, message: string, details?: string[]) {
  return new ApiErrorException(
    status,
    code,
    message,
    details?.map((attemptCode, index) => ({ field: `attempts.${index}`, message: attemptCode })),
  );
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const rejectWithError = reject as (reason: Error) => void;
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const reason: unknown = signal.reason;
      if (reason instanceof Error) rejectWithError(reason);
      else {
        const timeoutError = new Error('Provider request timed out');
        timeoutError.name = 'TimeoutError';
        rejectWithError(timeoutError);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (error instanceof Error) rejectWithError(error);
        else rejectWithError(new Error('Provider request failed'));
      },
    );
    if (signal.aborted) onAbort();
  });
}

function diagnosticStack(error: unknown): string[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  return error.stack
    .split('\n')
    .slice(1)
    .flatMap((frame) => {
      const location = frame.match(/(?:\(|at )(.+?):(\d+):\d+\)?$/);
      if (location === null) return [];
      const fileName = location[1]?.replace(/\\/g, '/').split('/').pop();
      return fileName === undefined
        ? []
        : [`${fileName.replace(/[A-Za-z0-9_-]{20,}/g, '[redacted]')}:${location[2]}`];
    })
    .slice(0, 3);
}

@Injectable()
export class AiService {
  private readonly circuit: CircuitBreaker;
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly providers: LlmProviderFactory,
    private readonly config: AppConfigService,
    private readonly redis: RedisService,
  ) {
    this.circuit = new CircuitBreaker();
  }

  async hasUsableProvider(userId: string): Promise<boolean> {
    return (
      (await this.prisma.aiProviderConfig.findFirst({
        where: { userId, enabled: true, apiKeyEnc: { not: null } },
        select: { id: true },
      })) !== null
    );
  }

  async generate(userId: string, input: AiGenerateInput): Promise<AiGenerateResult> {
    await this.enforceRequestLimit(userId);
    await this.enforceDailyLimit(userId);
    const candidates = await this.prisma.aiProviderConfig.findMany({
      where: { userId, enabled: true, apiKeyEnc: { not: null } },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    });
    if (candidates.length === 0) {
      throw aiError(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Configure an AI provider first');
    }

    const startAt = Date.now();
    const totalTimeoutMs = Math.max(
      1,
      Math.min(
        input.totalTimeoutMs ?? this.config.config.aiTotalTimeoutMs,
        this.config.config.aiBatchTotalTimeoutMs,
      ),
    );
    const requestTimeoutMs = Math.max(
      1,
      Math.min(
        input.timeoutMs ?? this.config.config.aiRequestTimeoutMs,
        this.config.config.aiBatchRequestTimeoutMs,
      ),
    );
    const attemptErrorCodes: AiProviderErrorCode[] = [];
    let attempts = 0;
    for (const candidate of candidates) {
      if (attempts >= this.config.config.aiMaxAttempts) break;
      if (!this.circuit.allow(candidate.id)) continue;
      const remaining = totalTimeoutMs - (Date.now() - startAt);
      if (remaining <= 0) {
        attemptErrorCodes.push('TIMEOUT');
        break;
      }
      attempts += 1;
      const attemptStarted = Date.now();
      const attemptController = new AbortController();
      const totalController = new AbortController();
      const attemptTimeout = Math.min(requestTimeoutMs, remaining);
      const attemptTimer = setTimeout(
        () => attemptController.abort(new DOMException('Timed out', 'TimeoutError')),
        attemptTimeout,
      );
      const totalTimer = setTimeout(
        () => totalController.abort(new DOMException('Timed out', 'TimeoutError')),
        remaining,
      );
      const signal = AbortSignal.any([attemptController.signal, totalController.signal]);
      const model = candidate.model ?? '';
      let rateSnapshot: ReturnType<typeof parseRateLimitHeaders> | undefined;
      try {
        const ciphertext = candidate.apiKeyEnc;
        if (ciphertext === null) throw new Error('Missing provider key');
        const context = `ai-provider-key:${userId}:${candidate.id}`;
        const key = this.encryption.decrypt(ciphertext, context);
        const provider = this.providers.create(candidate, key, (headers) => {
          rateSnapshot = parseRateLimitHeaders(headers);
        });
        const jsonMode =
          input.jsonMode === true && !(await this.jsonModeUnsupported(candidate.id, model));
        let sawDelta = false;
        const idleMs = Math.max(5000, Math.min(120000, input.streamIdleTimeoutMs ?? 30000));
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const resetIdle = () => {
          if (!input.onDelta) return;
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            attemptController.abort(new DOMException('Timed out', 'TimeoutError'));
          }, idleMs);
        };
        const wrappedOnDelta = input.onDelta
          ? (text: string) => {
              sawDelta = true;
              resetIdle();
              input.onDelta?.(text);
            }
          : undefined;
        if (wrappedOnDelta) resetIdle();
        const run = (useJsonMode: boolean) => {
          sawDelta = false;
          return withAbort(
            provider.generate({
              messages: input.messages,
              model,
              ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
              ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
              ...(input.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: input.reasoningEffort }),
              ...(useJsonMode ? { jsonMode: true } : {}),
              signal,
              ...(wrappedOnDelta ? { onDelta: wrappedOnDelta, idleTimeoutMs: idleMs + 2_000 } : {}),
            }),
            signal,
          );
        };
        let result: LlmGenerateResult;
        try {
          result = await run(jsonMode);
        } catch (error) {
          if (
            jsonMode &&
            error instanceof AiProviderError &&
            error.code === 'BAD_REQUEST' &&
            error.httpStatus === 400
          ) {
            if (sawDelta) input.onReset?.();
            await this.rememberJsonModeUnsupported(candidate.id, model);
            result = await run(false);
          } else {
            if (sawDelta) input.onReset?.();
            throw error;
          }
        } finally {
          if (idleTimer) clearTimeout(idleTimer);
        }
        await this.storeRateSnapshot(candidate.id, rateSnapshot);
        this.circuit.success(candidate.id);
        try {
          await this.prisma.aiProviderConfig.update({
            where: { id: candidate.id, userId },
            data: { status: AiProviderStatus.OK, lastErrorCode: null, lastCheckedAt: new Date() },
          });
          await this.writeUsage({
            userId,
            providerConfigId: candidate.id,
            providerKind: candidate.kind,
            model,
            feature: input.feature,
            input,
            result,
            latencyMs: Date.now() - attemptStarted,
            success: true,
            errorCode: null,
            requestId: input.requestId ?? null,
          });
        } catch {
          this.logger.warn(`AI success bookkeeping failed requestId=${input.requestId ?? 'none'}`);
        }
        return { ...result, providerKind: candidate.kind, model };
      } catch (error) {
        await this.storeRateSnapshot(candidate.id, rateSnapshot);
        const errorCode = mapProviderError(error);
        this.logProviderFailure(candidate.kind, errorCode, error, input.requestId ?? null);
        this.circuit.failure(candidate.id);
        attemptErrorCodes.push(errorCode);
        if (errorCode !== 'BAD_REQUEST') {
          await this.prisma.aiProviderConfig.update({
            where: { id: candidate.id, userId },
            data: {
              status: AiProviderStatus.ERROR,
              lastErrorCode: errorCode,
              lastCheckedAt: new Date(),
            },
          });
        }
        await this.writeUsage({
          userId,
          providerConfigId: candidate.id,
          providerKind: candidate.kind,
          model,
          feature: input.feature,
          input,
          latencyMs: Date.now() - attemptStarted,
          success: false,
          errorCode,
          requestId: input.requestId ?? null,
        });
      } finally {
        clearTimeout(attemptTimer);
        clearTimeout(totalTimer);
      }
    }
    throw aiError(
      503,
      ApiErrorCode.AI_UNAVAILABLE,
      'No configured AI provider is available',
      attemptErrorCodes,
    );
  }

  async testProvider(
    userId: string,
    providerId: string,
    requestId: string | null,
  ): Promise<{ ok: boolean; latencyMs: number; errorCode?: AiProviderErrorCode }> {
    const candidate = await this.prisma.aiProviderConfig.findFirst({
      where: { id: providerId, userId },
    });
    if (candidate === null) throw aiError(404, ApiErrorCode.NOT_FOUND, 'Not found');
    if (candidate.apiKeyEnc === null) {
      throw aiError(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Add a provider key before testing');
    }
    try {
      const { count } = await this.redis.incrementFixedWindow(`ai:test:${userId}`, 60);
      if (count > 5) throw aiError(429, ApiErrorCode.RATE_LIMITED, 'Too many provider tests');
    } catch (error) {
      if (error instanceof ApiErrorException) throw error;
      throw new ApiErrorException(
        503,
        ApiErrorCode.UPSTREAM_UNAVAILABLE,
        'Provider tests are temporarily unavailable',
      );
    }
    const startedAt = Date.now();
    const model = candidate.model ?? '';
    const testInput: AiGenerateInput = {
      feature: 'provider-test',
      messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
      maxTokens: 8,
      temperature: 0,
    };
    const signal = AbortSignal.timeout(this.config.config.aiRequestTimeoutMs);
    let result: LlmGenerateResult | undefined;
    let errorCode: AiProviderErrorCode | undefined;
    let rateSnapshot: ReturnType<typeof parseRateLimitHeaders> | undefined;
    try {
      const context = `ai-provider-key:${userId}:${candidate.id}`;
      const key = this.encryption.decrypt(candidate.apiKeyEnc, context);
      const provider = this.providers.create(candidate, key, (headers) => {
        rateSnapshot = parseRateLimitHeaders(headers);
      });
      result = await provider.generate({ ...testInput, model, signal });
      await this.storeRateSnapshot(candidate.id, rateSnapshot, true);
    } catch (error) {
      await this.storeRateSnapshot(candidate.id, rateSnapshot, true);
      errorCode = mapProviderError(error);
      this.logProviderFailure(candidate.kind, errorCode, error, requestId);
    }
    const latencyMs = Date.now() - startedAt;
    const ok = errorCode === undefined;
    await this.prisma.aiProviderConfig.update({
      where: { id: candidate.id, userId },
      data: {
        status: ok ? AiProviderStatus.OK : AiProviderStatus.ERROR,
        lastErrorCode: errorCode ?? null,
        lastCheckedAt: new Date(),
      },
    });
    await this.writeUsage({
      userId,
      providerConfigId: candidate.id,
      providerKind: candidate.kind,
      model,
      feature: 'provider-test',
      input: testInput,
      ...(result === undefined ? {} : { result }),
      latencyMs,
      success: ok,
      errorCode: errorCode ?? null,
      requestId,
    });
    return { ok, latencyMs, ...(errorCode === undefined ? {} : { errorCode }) };
  }

  private async enforceRequestLimit(userId: string): Promise<void> {
    await this.consumeRedisRequestLimit(userId);
  }

  private async enforceDailyLimit(userId: string): Promise<void> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [usage, setting] = await Promise.all([
      this.prisma.aiUsageRecord.aggregate({
        where: { userId, createdAt: { gt: since }, success: true },
        _sum: { inputTokens: true, outputTokens: true },
      }),
      this.prisma.aiUserSettings.findUnique({
        where: { userId },
        select: { dailyTokenLimit: true },
      }),
    ]);
    const total = (usage._sum.inputTokens ?? 0) + (usage._sum.outputTokens ?? 0);
    const limit = effectiveDailyLimit(
      setting?.dailyTokenLimit,
      this.config.config.aiDailyTokenLimit,
      this.config.config.aiDailyTokenLimitMax,
    );
    if (total >= limit) {
      throw aiError(429, ApiErrorCode.AI_LIMIT_REACHED, 'AI daily token limit reached');
    }
  }

  private async consumeRedisRequestLimit(userId: string): Promise<void> {
    try {
      const { count } = await this.redis.incrementFixedWindow(`ai:rpm:${userId}`, 60);
      if (count > this.config.config.aiRequestsPerMinute) {
        throw aiError(429, ApiErrorCode.AI_LIMIT_REACHED, 'AI request limit reached');
      }
    } catch (error) {
      if (error instanceof ApiErrorException) throw error;
      const now = Date.now();
      if (now - this.redisWarningAt >= 60_000) {
        this.redisWarningAt = now;
        this.logger.warn('AI request limiter unavailable; allowing request');
      }
    }
  }

  private redisWarningAt = 0;

  private async storeRateSnapshot(
    configId: string,
    snapshot?: ReturnType<typeof parseRateLimitHeaders>,
    clearIfEmpty = false,
  ): Promise<void> {
    if (!snapshot || Object.keys(snapshot).length === 0) {
      if (clearIfEmpty) await this.redis.delete(`ai:limits:${configId}`).catch(() => undefined);
      return;
    }
    try {
      await this.redis.setWithTtl(
        `ai:limits:${configId}`,
        JSON.stringify({ source: 'HEADERS', capturedAt: new Date().toISOString(), ...snapshot }),
        7 * 24 * 60 * 60,
      );
    } catch {
      /* provider snapshots are best effort */
    }
  }

  private async writeUsage(args: {
    userId: string;
    providerConfigId: string;
    providerKind: AiProviderKind;
    model: string;
    feature: string;
    input: AiGenerateInput;
    result?: LlmGenerateResult;
    latencyMs: number;
    success: boolean;
    errorCode: string | null;
    requestId: string | null;
  }): Promise<void> {
    const tokens = estimateTokens(args.input, args.result);
    await this.prisma.aiUsageRecord.create({
      data: {
        userId: args.userId,
        providerConfigId: args.providerConfigId,
        providerKind: args.providerKind,
        model: args.model,
        feature: args.feature,
        ...tokens,
        latencyMs: args.latencyMs,
        success: args.success,
        errorCode: args.errorCode,
        requestId: args.requestId,
      },
    });
  }

  private jsonModeUnsupportedKey(providerConfigId: string, model: string): string {
    return `ai:json-mode-unsupported:${providerConfigId}:${model}`;
  }

  private async jsonModeUnsupported(providerConfigId: string, model: string): Promise<boolean> {
    try {
      return (
        (await this.redis.client.get(this.jsonModeUnsupportedKey(providerConfigId, model))) === '1'
      );
    } catch {
      return false;
    }
  }

  private async rememberJsonModeUnsupported(
    providerConfigId: string,
    model: string,
  ): Promise<void> {
    try {
      await this.redis.setWithTtl(this.jsonModeUnsupportedKey(providerConfigId, model), '1', 3600);
    } catch {
      this.logger.warn(`AI json-mode memory storage failed provider=${providerConfigId}`);
    }
  }

  private logProviderFailure(
    providerKind: AiProviderKind,
    errorCode: AiProviderErrorCode,
    error: unknown,
    requestId: string | null,
  ): void {
    const { causeName, causeCode, httpStatus, providerStatus } = providerFailureCause(error);
    const includeDebugStack =
      errorCode === 'UNKNOWN' && this.config.config.nodeEnv === 'development';
    this.logger.warn({
      providerKind,
      errorCode,
      causeName,
      causeCode,
      httpStatus,
      providerStatus,
      requestId,
      ...(includeDebugStack ? { debugStack: diagnosticStack(error) } : {}),
    });
  }
}
