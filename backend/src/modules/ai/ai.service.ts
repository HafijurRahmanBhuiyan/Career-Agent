import { Injectable, Logger } from '@nestjs/common';
import { AiProviderKind, AiProviderStatus } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { AppConfigService } from '../../config/app-config.service';
import { EncryptionService } from '../secrets/encryption.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CircuitBreaker } from './circuit-breaker';
import { LlmGenerateResult, LlmMessage, LlmProviderFactory } from './providers/llm-provider';
import { AiProviderErrorCode, mapProviderError, providerFailureCause } from './provider-error';

export interface AiGenerateInput {
  feature: string;
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  requestId?: string | null;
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

function redactDiagnosticMessage(message: string, providerApiKey: string | null): string {
  const withKeyRedacted = providerApiKey
    ? message.split(providerApiKey).join('[redacted]')
    : message;
  return withKeyRedacted.replace(/[A-Za-z0-9_-]{20,}/g, '[redacted]').slice(0, 300);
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
    private readonly limiter: FixedWindowLimiter,
    private readonly encryption: EncryptionService,
    private readonly providers: LlmProviderFactory,
    private readonly config: AppConfigService,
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
    this.enforceRequestLimit(userId);
    await this.enforceDailyLimit(userId);
    const candidates = await this.prisma.aiProviderConfig.findMany({
      where: { userId, enabled: true, apiKeyEnc: { not: null } },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    });
    if (candidates.length === 0) {
      throw aiError(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Configure an AI provider first');
    }

    const startAt = Date.now();
    const attemptErrorCodes: AiProviderErrorCode[] = [];
    let attempts = 0;
    for (const candidate of candidates) {
      if (attempts >= this.config.config.aiMaxAttempts) break;
      if (!this.circuit.allow(candidate.id)) continue;
      const remaining = this.config.config.aiTotalTimeoutMs - (Date.now() - startAt);
      if (remaining <= 0) {
        attemptErrorCodes.push('TIMEOUT');
        break;
      }
      attempts += 1;
      const attemptStarted = Date.now();
      let providerApiKey: string | null = null;
      const attemptController = new AbortController();
      const totalController = new AbortController();
      const attemptTimeout = Math.min(this.config.config.aiRequestTimeoutMs, remaining);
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
      try {
        const ciphertext = candidate.apiKeyEnc;
        if (ciphertext === null) throw new Error('Missing provider key');
        const context = `ai-provider-key:${userId}:${candidate.id}`;
        const key = this.encryption.decrypt(ciphertext, context);
        providerApiKey = key;
        const provider = this.providers.create(candidate, key);
        const result = await withAbort(
          provider.generate({
            messages: input.messages,
            model,
            ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
            ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
            signal,
          }),
          signal,
        );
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
        const errorCode = mapProviderError(error);
        this.logProviderFailure(
          candidate.kind,
          errorCode,
          error,
          input.requestId ?? null,
          providerApiKey,
        );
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
    this.limiter.consume(`ai-provider-test:${userId}`, 5, 60_000, () => {
      throw aiError(429, ApiErrorCode.RATE_LIMITED, 'Too many provider tests');
    });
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
    let providerApiKey: string | null = null;
    try {
      const context = `ai-provider-key:${userId}:${candidate.id}`;
      const key = this.encryption.decrypt(candidate.apiKeyEnc, context);
      providerApiKey = key;
      const provider = this.providers.create(candidate, key);
      result = await provider.generate({ ...testInput, model, signal });
    } catch (error) {
      errorCode = mapProviderError(error);
      this.logProviderFailure(candidate.kind, errorCode, error, requestId, providerApiKey);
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

  private enforceRequestLimit(userId: string): void {
    this.limiter.consume(
      `ai-generate:${userId}`,
      this.config.config.aiRequestsPerMinute,
      60_000,
      () => {
        throw aiError(429, ApiErrorCode.AI_LIMIT_REACHED, 'AI request limit reached');
      },
    );
  }

  private async enforceDailyLimit(userId: string): Promise<void> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usage = await this.prisma.aiUsageRecord.aggregate({
      where: { userId, createdAt: { gte: since }, success: true },
      _sum: { inputTokens: true, outputTokens: true },
    });
    const total = (usage._sum.inputTokens ?? 0) + (usage._sum.outputTokens ?? 0);
    if (total >= this.config.config.aiDailyTokenLimit) {
      throw aiError(429, ApiErrorCode.AI_LIMIT_REACHED, 'AI daily token limit reached');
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

  private logProviderFailure(
    providerKind: AiProviderKind,
    errorCode: AiProviderErrorCode,
    error: unknown,
    requestId: string | null,
    providerApiKey: string | null,
  ): void {
    const { causeName, causeCode, httpStatus, providerStatus } = providerFailureCause(error);
    const includeDebugDetails =
      errorCode === 'UNKNOWN' && this.config.config.nodeEnv === 'development';
    this.logger.warn({
      providerKind,
      errorCode,
      causeName,
      causeCode,
      httpStatus,
      providerStatus,
      requestId,
      ...(includeDebugDetails
        ? {
            debugMessage: redactDiagnosticMessage(
              error instanceof Error ? error.message : '',
              providerApiKey,
            ),
            debugStack: diagnosticStack(error),
          }
        : {}),
    });
  }
}
