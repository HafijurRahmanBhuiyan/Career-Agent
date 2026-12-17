import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { ApiValidationException } from '../../common/validation';
import { uuidv7 } from '../../common/uuidv7';
import { AppConfigService } from '../../config/app-config.service';
import { AiProviderKind, AiProviderStatus } from '../../generated/prisma/client';
import { EncryptionService } from '../secrets/encryption.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AiNetworkService } from './net/ai-network.service';
import { PROVIDER_CATALOG, builtinProvider } from './ai.catalog';
import { AiProviderError } from './provider-error';
import { RedisService } from '../../redis/redis.service';
import {
  computeDailyWindow,
  effectiveDailyLimit,
  isOpenRouterHost,
  mapOpenRouterKeyInfo,
  sanitizeLimitSnapshot,
} from './ai-limits';
import {
  CreateAiProviderDto,
  OrderAiProvidersDto,
  UpdateAiProviderDto,
} from './dto/ai-provider.dto';

function conflict(): ApiErrorException {
  return new ApiErrorException(409, ApiErrorCode.CONFLICT, 'AI provider configuration conflict');
}

function notFound(): ApiErrorException {
  return new ApiErrorException(404, ApiErrorCode.NOT_FOUND, 'Not found');
}

function validation(field: string, message: string): ApiValidationException {
  return new ApiValidationException([{ field, message }]);
}

function uniqueConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function responseItem(provider: {
  id: string;
  kind: AiProviderKind;
  displayName: string;
  baseUrl: string | null;
  model: string | null;
  enabled: boolean;
  priority: number;
  apiKeyEnc: string | null;
  keyLast4: string | null;
  status: AiProviderStatus;
  lastErrorCode: string | null;
  lastCheckedAt: Date | null;
  version: number;
}) {
  return {
    id: provider.id,
    kind: provider.kind,
    displayName: provider.displayName,
    baseUrl: provider.baseUrl,
    model: provider.model,
    enabled: provider.enabled,
    priority: provider.priority,
    hasKey: provider.apiKeyEnc !== null,
    keyLast4: provider.apiKeyEnc === null ? null : provider.keyLast4,
    status: provider.status,
    lastErrorCode: provider.lastErrorCode,
    lastCheckedAt: provider.lastCheckedAt,
    version: provider.version,
  };
}

async function validateProviderBaseUrl(network: AiNetworkService, value: string): Promise<string> {
  try {
    return (await network.validateBaseUrl(value)).baseUrl.toString().replace(/\/$/, '');
  } catch (error) {
    if (error instanceof AiProviderError) {
      throw validation(
        'baseUrl',
        error.code === 'NETWORK'
          ? 'could not resolve the provider host'
          : 'must be a permitted HTTPS provider URL',
      );
    }
    throw error;
  }
}

@Injectable()
export class AiProviderConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly network: AiNetworkService,
    private readonly config: AppConfigService,
    private readonly redis: RedisService,
  ) {}

  async list(userId: string) {
    const items = await this.prisma.aiProviderConfig.findMany({
      where: { userId },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    });
    return { items: items.map(responseItem), catalog: PROVIDER_CATALOG, limit: 20 };
  }

  async create(userId: string, input: CreateAiProviderDto) {
    const builtin = builtinProvider(input.kind);
    if (input.kind === AiProviderKind.CUSTOM_OPENAI_COMPATIBLE) {
      if (!input.displayName) throw validation('displayName', 'is required for custom providers');
      if (!input.model) throw validation('model', 'is required for custom providers');
      if (!input.baseUrl) throw validation('baseUrl', 'is required for custom providers');
    } else if (input.baseUrl !== undefined || input.baseUrl === null) {
      throw validation('baseUrl', 'must not be set for built-in providers');
    }
    const normalizedUrl = input.baseUrl
      ? await validateProviderBaseUrl(this.network, input.baseUrl)
      : null;
    const displayName = input.displayName ?? builtin?.label;
    const model = input.model ?? builtin?.defaultModel;
    if (displayName === undefined || model === undefined) {
      throw validation('kind', 'is not supported');
    }
    const id = uuidv7();
    const apiKeyEnc = this.encryption.encrypt(input.apiKey, `ai-provider-key:${userId}:${id}`);
    try {
      const provider = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          WITH advisory_lock AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))
          )
          SELECT 1 FROM advisory_lock
        `;
        const existing = await tx.aiProviderConfig.findMany({ where: { userId } });
        if (existing.length >= 20) {
          throw new ApiErrorException(422, ApiErrorCode.LIMIT_REACHED, 'Provider limit reached');
        }
        if (
          input.kind !== AiProviderKind.CUSTOM_OPENAI_COMPATIBLE &&
          existing.some((item) => item.kind === input.kind)
        ) {
          throw conflict();
        }
        return tx.aiProviderConfig.create({
          data: {
            id,
            userId,
            kind: input.kind,
            displayName,
            baseUrl: normalizedUrl,
            model,
            apiKeyEnc,
            keyLast4: input.apiKey.slice(-4),
            enabled: input.enabled ?? true,
            priority: existing.reduce((highest, item) => Math.max(highest, item.priority), -1) + 1,
          },
        });
      });
      return responseItem(provider);
    } catch (error) {
      if (uniqueConflict(error)) throw conflict();
      throw error;
    }
  }

  async update(userId: string, id: string, input: UpdateAiProviderDto) {
    const current = await this.prisma.aiProviderConfig.findFirst({ where: { id, userId } });
    if (current === null) throw notFound();
    if (current.version !== input.version) throw conflict();
    let baseUrl = current.baseUrl;
    if (current.kind === AiProviderKind.CUSTOM_OPENAI_COMPATIBLE) {
      if (input.baseUrl !== undefined) {
        baseUrl = await validateProviderBaseUrl(this.network, input.baseUrl);
      }
      if (baseUrl === null) throw validation('baseUrl', 'is required for custom providers');
    } else if (input.baseUrl !== undefined) {
      throw validation('baseUrl', 'must not be set for built-in providers');
    }
    let apiKeyEnc = current.apiKeyEnc;
    let keyLast4 = current.keyLast4;
    if (input.apiKey !== undefined) {
      apiKeyEnc = this.encryption.encrypt(input.apiKey, `ai-provider-key:${userId}:${id}`);
      keyLast4 = input.apiKey.slice(-4);
    } else if (apiKeyEnc !== null && this.encryption.needsRotation(apiKeyEnc)) {
      const plaintext = this.encryption.decrypt(apiKeyEnc, `ai-provider-key:${userId}:${id}`);
      apiKeyEnc = this.encryption.encrypt(plaintext, `ai-provider-key:${userId}:${id}`);
    }
    try {
      const updatedCount = await this.prisma.aiProviderConfig.updateMany({
        where: { id, userId, version: input.version },
        data: {
          displayName: input.displayName,
          baseUrl,
          model: input.model,
          enabled: input.enabled,
          apiKeyEnc,
          keyLast4,
          version: { increment: 1 },
        },
      });
      if (updatedCount.count !== 1) throw conflict();
      const updated = await this.prisma.aiProviderConfig.findFirstOrThrow({
        where: { id, userId },
      });
      if (input.apiKey !== undefined || baseUrl !== current.baseUrl) {
        await this.redis.delete(`ai:limits:${id}`).catch(() => undefined);
      }
      return responseItem(updated);
    } catch (error) {
      if (uniqueConflict(error)) throw conflict();
      throw error;
    }
  }

  async reorder(userId: string, input: OrderAiProvidersDto): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        WITH advisory_lock AS MATERIALIZED (
          SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))
        )
        SELECT 1 FROM advisory_lock
      `;
      const current = await tx.aiProviderConfig.findMany({
        where: { userId },
        select: { id: true },
      });
      const wanted = new Set(input.ids);
      const foreign = await tx.aiProviderConfig.findFirst({
        where: { id: { in: input.ids }, userId: { not: userId } },
        select: { id: true },
      });
      if (foreign !== null) throw notFound();
      if (
        wanted.size !== input.ids.length ||
        wanted.size !== current.length ||
        current.some(({ id }) => !wanted.has(id))
      ) {
        throw validation('ids', 'must contain exactly the caller’s provider ids');
      }
      await Promise.all(
        input.ids.map((id, priority) =>
          tx.aiProviderConfig.updateMany({ where: { id, userId }, data: { priority } }),
        ),
      );
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    const deleted = await this.prisma.aiProviderConfig.deleteMany({ where: { id, userId } });
    if (deleted.count !== 1) throw notFound();
    await this.redis.delete(`ai:limits:${id}`).catch(() => undefined);
  }

  async usage(userId: string) {
    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const thirtyDaysAgo = new Date(todayStart.getTime() - 29 * 24 * 60 * 60 * 1000);
    const records = await this.prisma.aiUsageRecord.findMany({
      where: { userId, createdAt: { gte: thirtyDaysAgo } },
      include: { providerConfig: { select: { displayName: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const todayRows = records.filter((record) => record.createdAt >= todayStart);
    const daily = new Map<
      string,
      {
        date: string;
        requests: number;
        inputTokens: number;
        outputTokens: number;
        failures: number;
      }
    >();
    for (let offset = 0; offset < 30; offset += 1) {
      const date = new Date(thirtyDaysAgo.getTime() + offset * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      daily.set(date, { date, requests: 0, inputTokens: 0, outputTokens: 0, failures: 0 });
    }
    const byProvider = new Map<
      string,
      { kind: AiProviderKind; displayName: string; requests: number; failures: number }
    >();
    for (const record of records) {
      const date = record.createdAt.toISOString().slice(0, 10);
      const day = daily.get(date);
      if (day !== undefined) {
        day.requests += 1;
        day.inputTokens += record.inputTokens;
        day.outputTokens += record.outputTokens;
        if (!record.success) day.failures += 1;
      }
      const name = record.providerConfig?.displayName ?? record.providerKind;
      const key = `${record.providerKind}:${record.providerConfigId ?? name}`;
      const stats = byProvider.get(key) ?? {
        kind: record.providerKind,
        displayName: name,
        requests: 0,
        failures: 0,
      };
      stats.requests += 1;
      if (!record.success) stats.failures += 1;
      byProvider.set(key, stats);
    }
    return {
      today: {
        requests: todayRows.length,
        inputTokens: todayRows.reduce((sum, record) => sum + record.inputTokens, 0),
        outputTokens: todayRows.reduce((sum, record) => sum + record.outputTokens, 0),
      },
      dailyTokenLimit: this.config.aiDailyTokenLimit,
      requestsPerMinute: this.config.aiRequestsPerMinute,
      last30Days: [...daily.values()],
      byProvider: [...byProvider.values()],
    };
  }

  async limits(userId: string) {
    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const [setting, providerRows, windowRows, usageGroups, lastUsedGroups, usage24Groups] =
      await Promise.all([
        this.prisma.aiUserSettings.findUnique({
          where: { userId },
          select: { dailyTokenLimit: true },
        }),
        this.prisma.aiProviderConfig.findMany({
          where: { userId },
          orderBy: [{ priority: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.aiUsageRecord.findMany({
          where: { userId, success: true, createdAt: { gt: since24h } },
          select: { createdAt: true, inputTokens: true, outputTokens: true },
          orderBy: { createdAt: 'asc' },
          take: 5000,
        }),
        this.prisma.aiUsageRecord.groupBy({
          by: ['providerConfigId', 'success'],
          where: { userId, createdAt: { gte: since30d } },
          _count: { _all: true },
          _sum: { inputTokens: true, outputTokens: true },
          _max: { createdAt: true },
        }),
        this.prisma.aiUsageRecord.groupBy({
          by: ['providerConfigId'],
          where: { userId },
          _max: { createdAt: true },
        }),
        this.prisma.aiUsageRecord.groupBy({
          by: ['providerConfigId', 'success'],
          where: { userId, createdAt: { gt: since24h } },
          _count: { _all: true },
          _sum: { inputTokens: true, outputTokens: true },
        }),
      ]);
    const dailyTokenLimit = effectiveDailyLimit(
      setting?.dailyTokenLimit,
      this.config.aiDailyTokenLimit,
      this.config.aiDailyTokenLimitMax,
    );
    const window = computeDailyWindow(windowRows, now, dailyTokenLimit);
    let reportedSnapshots: Array<string | null> = [];
    try {
      reportedSnapshots = await this.redis.getMany(providerRows.map(({ id }) => `ai:limits:${id}`));
    } catch {
      /* limits are best effort */
    }
    const usageByProvider = new Map<
      string,
      {
        requests24h: number;
        tokens24h: number;
        failures24h: number;
        tokens30d: number;
        lastUsedAt: Date | null;
      }
    >();
    for (const row of usageGroups) {
      if (row.providerConfigId === null) continue;
      const stats = usageByProvider.get(row.providerConfigId) ?? {
        requests24h: 0,
        tokens24h: 0,
        failures24h: 0,
        tokens30d: 0,
        lastUsedAt: null,
      };
      if (row.success) {
        stats.tokens30d += (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
      }
      if (row._max.createdAt && (!stats.lastUsedAt || row._max.createdAt > stats.lastUsedAt))
        stats.lastUsedAt = row._max.createdAt;
      usageByProvider.set(row.providerConfigId, stats);
    }
    for (const row of usage24Groups) {
      if (row.providerConfigId === null) continue;
      const stats = usageByProvider.get(row.providerConfigId) ?? {
        requests24h: 0,
        tokens24h: 0,
        failures24h: 0,
        tokens30d: 0,
        lastUsedAt: null,
      };
      stats.requests24h += row._count._all;
      if (row.success) {
        stats.tokens24h += (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
      } else {
        stats.failures24h += row._count._all;
      }
      usageByProvider.set(row.providerConfigId, stats);
    }
    for (const row of lastUsedGroups) {
      if (row.providerConfigId === null || !row._max.createdAt) continue;
      const stats = usageByProvider.get(row.providerConfigId) ?? {
        requests24h: 0,
        tokens24h: 0,
        failures24h: 0,
        tokens30d: 0,
        lastUsedAt: null,
      };
      stats.lastUsedAt = row._max.createdAt;
      usageByProvider.set(row.providerConfigId, stats);
    }
    const providers = providerRows.map((provider, index) => {
      let reported: Record<string, unknown> | null = null;
      try {
        const snapshot = reportedSnapshots[index];
        if (snapshot) {
          const parsed: unknown = JSON.parse(snapshot);
          reported = sanitizeLimitSnapshot(parsed);
        }
      } catch {
        reported = null;
      }
      return {
        id: provider.id,
        kind: provider.kind,
        displayName: provider.displayName,
        model: provider.model,
        enabled: provider.enabled,
        status: provider.status,
        lastErrorCode: provider.lastErrorCode,
        usage: usageByProvider.get(provider.id) ?? {
          requests24h: 0,
          tokens24h: 0,
          failures24h: 0,
          tokens30d: 0,
          lastUsedAt: null,
        },
        reported,
      };
    });
    let requestWindow = { count: 0, ttl: 0 };
    try {
      requestWindow = await this.redis.peekFixedWindow(`ai:rpm:${userId}`);
    } catch {
      /* report an empty view if Redis is down */
    }
    return {
      account: {
        dailyTokenLimit,
        defaultDailyTokenLimit: this.config.aiDailyTokenLimit,
        maxDailyTokenLimit: this.config.aiDailyTokenLimitMax,
        isCustom: setting?.dailyTokenLimit !== null && setting?.dailyTokenLimit !== undefined,
        ...window,
        window: 'rolling-24h',
        requestsPerMinute: {
          limit: this.config.aiRequestsPerMinute,
          used: requestWindow.count,
          resetsInSeconds: requestWindow.ttl,
        },
      },
      providers,
    };
  }

  async updateDailyLimit(userId: string, value: unknown) {
    if (
      value !== null &&
      (!Number.isInteger(value) ||
        (value as number) < 1000 ||
        (value as number) > this.config.aiDailyTokenLimitMax)
    ) {
      throw new ApiValidationException([
        {
          field: 'dailyTokenLimit',
          message: `must be null or an integer from 1000 to ${this.config.aiDailyTokenLimitMax}`,
        },
      ]);
    }
    await this.prisma.aiUserSettings.upsert({
      where: { userId },
      create: { userId, dailyTokenLimit: value as number | null },
      update: { dailyTokenLimit: value as number | null },
    });
    return (await this.limits(userId)).account;
  }

  async refreshProviderLimits(userId: string, id: string) {
    const provider = await this.prisma.aiProviderConfig.findFirst({ where: { id, userId } });
    if (!provider) throw notFound();
    let refreshLimit: { count: number; ttl: number };
    try {
      refreshLimit = await this.redis.incrementFixedWindow(`ai:limits-refresh:${userId}`, 60);
    } catch {
      throw new ApiErrorException(
        503,
        ApiErrorCode.UPSTREAM_UNAVAILABLE,
        'Limits are temporarily unavailable',
      );
    }
    if (refreshLimit.count > 6)
      throw new ApiErrorException(429, ApiErrorCode.RATE_LIMITED, 'Too many limit refreshes');
    if (!isOpenRouterHost(provider.baseUrl)) return { supported: false };
    if (!provider.apiKeyEnc)
      throw new ApiErrorException(
        422,
        ApiErrorCode.AI_NOT_CONFIGURED,
        'Configure this provider first',
      );
    const apiKey = this.encryption.decrypt(provider.apiKeyEnc, `ai-provider-key:${userId}:${id}`);
    let response: Response;
    try {
      const origin = new URL(provider.baseUrl!).origin;
      response = await this.network.fetch(new URL('/api/v1/key', origin), {
        method: 'GET',
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.config.aiRequestTimeoutMs),
      });
    } catch {
      throw new ApiErrorException(
        503,
        ApiErrorCode.UPSTREAM_UNAVAILABLE,
        'Provider limits could not be refreshed',
      );
    }
    if (!response.ok)
      throw new ApiErrorException(
        503,
        ApiErrorCode.UPSTREAM_UNAVAILABLE,
        'Provider limits could not be refreshed',
      );
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiErrorException(
        503,
        ApiErrorCode.UPSTREAM_UNAVAILABLE,
        'Provider limits could not be refreshed',
      );
    }
    const mapped = mapOpenRouterKeyInfo(payload);
    const snapshot = { source: 'KEY_ENDPOINT', capturedAt: new Date().toISOString(), ...mapped };
    await this.redis
      .setWithTtl(`ai:limits:${id}`, JSON.stringify(snapshot), 7 * 24 * 60 * 60)
      .catch(() => undefined);
    return { supported: true, ...snapshot };
  }
}
