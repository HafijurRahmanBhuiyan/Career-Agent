export interface UsageWindowRow {
  createdAt: Date;
  inputTokens: number;
  outputTokens: number;
}

export interface DailyWindow {
  usedTokens: number;
  remainingTokens: number;
  nextReleaseAt: Date | null;
  nextReleaseTokens: number;
  fullResetAt: Date | null;
  availableAgainAt: Date | null;
}

export function effectiveDailyLimit(
  userSetting: number | null | undefined,
  defaultLimit: number,
  maxLimit: number,
): number {
  return Math.min(userSetting ?? defaultLimit, maxLimit);
}

export function computeDailyWindow(rows: UsageWindowRow[], now: Date, limit: number): DailyWindow {
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  const valid = rows
    .filter((row) => row.createdAt.getTime() > cutoff && row.createdAt.getTime() <= now.getTime())
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const tokenCount = (row: UsageWindowRow) =>
    Math.max(0, row.inputTokens) + Math.max(0, row.outputTokens);
  const usedTokens = valid.reduce((sum, row) => sum + tokenCount(row), 0);
  let availableAgainAt: Date | null = null;
  if (usedTokens >= limit) {
    let remaining = usedTokens;
    for (const row of valid) {
      remaining -= tokenCount(row);
      if (remaining < limit) {
        availableAgainAt = new Date(row.createdAt.getTime() + 24 * 60 * 60 * 1000);
        break;
      }
    }
  }
  const oldest = valid[0];
  const newest = valid[valid.length - 1];
  return {
    usedTokens,
    remainingTokens: Math.max(0, limit - usedTokens),
    nextReleaseAt: oldest ? new Date(oldest.createdAt.getTime() + 24 * 60 * 60 * 1000) : null,
    nextReleaseTokens: oldest ? tokenCount(oldest) : 0,
    fullResetAt: newest ? new Date(newest.createdAt.getTime() + 24 * 60 * 60 * 1000) : null,
    availableAgainAt,
  };
}

export type NormalizedRateLimits = {
  requests?: { limit: number; remaining: number; resetsAt?: string };
  tokens?: { limit: number; remaining: number; resetsAt?: string };
  retryAfterSeconds?: number;
};

function safeNumber(value: string | null | undefined): number | undefined {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1_000_000_000 ? parsed : undefined;
}

function durationMs(value: string | null): number | undefined {
  if (value === null) return undefined;
  const input = value.trim();
  const token = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/gy;
  let position = 0;
  let total = 0;
  while (position < input.length) {
    token.lastIndex = position;
    const match = token.exec(input);
    if (!match) return undefined;
    const multiplier = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
      match[2] as 'ms' | 's' | 'm' | 'h' | 'd'
    ];
    total += Number(match[1]) * multiplier;
    position = token.lastIndex;
  }
  return total <= 365 * 86_400_000 ? total : undefined;
}

function header(
  headers: Headers | Record<string, string | undefined>,
  name: string,
): string | null {
  if (headers instanceof Headers) return headers.get(name);
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name);
  return key ? (headers[key] ?? null) : null;
}

function pair(
  headers: Headers | Record<string, string | undefined>,
  names: { limit: string[]; remaining: string[]; reset: string[] },
): { limit: number; remaining: number; resetsAt?: string } | undefined {
  const limit = names.limit
    .map((name) => safeNumber(header(headers, name)))
    .find((value) => value !== undefined);
  const remaining = names.remaining
    .map((name) => safeNumber(header(headers, name)))
    .find((value) => value !== undefined);
  if (limit === undefined || remaining === undefined) return undefined;
  let resetsAt: string | undefined;
  for (const name of names.reset) {
    const value = header(headers, name);
    if (value === null) continue;
    const ms = durationMs(value);
    const dateMs =
      ms ?? (Number.isFinite(Date.parse(value)) ? Date.parse(value) - Date.now() : undefined);
    if (dateMs !== undefined && dateMs >= 0 && dateMs <= 365 * 86_400_000) {
      resetsAt = new Date(Date.now() + dateMs).toISOString();
      break;
    }
  }
  return { limit, remaining, ...(resetsAt ? { resetsAt } : {}) };
}

export function parseRateLimitHeaders(
  headers: Headers | Record<string, string | undefined>,
): NormalizedRateLimits {
  const requests = pair(headers, {
    limit: [
      'x-ratelimit-limit-requests',
      'x-ratelimit-limit-req-minute',
      'x-ratelimit-limit-req-second',
    ],
    remaining: [
      'x-ratelimit-remaining-requests',
      'x-ratelimit-remaining-req-minute',
      'x-ratelimit-remaining-req-second',
    ],
    reset: [
      'x-ratelimit-reset-requests',
      'x-ratelimit-reset-req-minute',
      'x-ratelimit-reset-req-second',
    ],
  });
  const tokens = pair(headers, {
    limit: ['x-ratelimit-limit-tokens', 'x-ratelimit-limit-tokens-minute'],
    remaining: ['x-ratelimit-remaining-tokens', 'x-ratelimit-remaining-tokens-minute'],
    reset: ['x-ratelimit-reset-tokens', 'x-ratelimit-reset-tokens-minute'],
  });
  const anthropicRequests =
    requests ??
    pair(headers, {
      limit: ['anthropic-ratelimit-requests-limit'],
      remaining: ['anthropic-ratelimit-requests-remaining'],
      reset: ['anthropic-ratelimit-requests-reset'],
    });
  const anthropicTokens =
    tokens ??
    pair(headers, {
      limit: ['anthropic-ratelimit-tokens-limit'],
      remaining: ['anthropic-ratelimit-tokens-remaining'],
      reset: ['anthropic-ratelimit-tokens-reset'],
    });
  const retry = safeNumber(header(headers, 'retry-after'));
  return {
    ...(anthropicRequests ? { requests: anthropicRequests } : {}),
    ...(anthropicTokens ? { tokens: anthropicTokens } : {}),
    ...(retry !== undefined && retry <= 86_400 ? { retryAfterSeconds: retry } : {}),
  };
}

export function mapOpenRouterKeyInfo(value: unknown) {
  const data =
    typeof value === 'object' && value !== null && 'data' in value
      ? (value as { data?: unknown }).data
      : undefined;
  if (typeof data !== 'object' || data === null) return {};
  const row = data as Record<string, unknown>;
  const number = (item: unknown) =>
    typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= 1_000_000_000
      ? item
      : undefined;
  const free = row.free_model_daily_requests;
  const freeModelDailyRequests =
    typeof free === 'object' && free !== null
      ? {
          ...(number((free as Record<string, unknown>).limit) === undefined
            ? {}
            : { limit: number((free as Record<string, unknown>).limit) }),
          ...(number((free as Record<string, unknown>).remaining) === undefined
            ? {}
            : { remaining: number((free as Record<string, unknown>).remaining) }),
          ...(number((free as Record<string, unknown>).used) === undefined
            ? {}
            : { used: number((free as Record<string, unknown>).used) }),
        }
      : undefined;
  return {
    credits:
      number(row.limit) === undefined && number(row.limit_remaining) === undefined
        ? undefined
        : {
            ...(number(row.limit) === undefined ? {} : { limit: number(row.limit) }),
            ...(number(row.limit_remaining) === undefined
              ? {}
              : { remaining: number(row.limit_remaining) }),
            ...(row.limit_reset === null
              ? { resetInterval: null }
              : typeof row.limit_reset === 'string' &&
                  ['daily', 'weekly', 'monthly'].includes(row.limit_reset)
                ? { resetInterval: row.limit_reset }
                : {}),
          },
    usageDaily: number(row.usage_daily),
    freeTier: typeof row.is_free_tier === 'boolean' ? row.is_free_tier : undefined,
    freeModelDailyRequests:
      freeModelDailyRequests && Object.keys(freeModelDailyRequests).length
        ? freeModelDailyRequests
        : undefined,
  };
}

export function isOpenRouterHost(value: string | null): boolean {
  try {
    return value !== null && new URL(value).hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return false;
  }
}

export function sanitizeLimitSnapshot(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (
    (row.source !== 'HEADERS' && row.source !== 'KEY_ENDPOINT') ||
    typeof row.capturedAt !== 'string' ||
    !Number.isFinite(Date.parse(row.capturedAt))
  )
    return null;
  const cleanNumber = (input: unknown) =>
    typeof input === 'number' && Number.isFinite(input) && input >= 0 && input <= 1_000_000_000
      ? input
      : undefined;
  const cleanPair = (input: unknown) => {
    if (typeof input !== 'object' || input === null) return undefined;
    const item = input as Record<string, unknown>;
    const limit = cleanNumber(item.limit);
    const remaining = cleanNumber(item.remaining);
    if (limit === undefined || remaining === undefined) return undefined;
    const resetsAt =
      typeof item.resetsAt === 'string' && Number.isFinite(Date.parse(item.resetsAt))
        ? new Date(item.resetsAt).toISOString()
        : undefined;
    return { limit, remaining, ...(resetsAt ? { resetsAt } : {}) };
  };
  const result: Record<string, unknown> = {
    source: row.source,
    capturedAt: new Date(row.capturedAt).toISOString(),
  };
  const requests = cleanPair(row.requests);
  const tokens = cleanPair(row.tokens);
  if (requests) result.requests = requests;
  if (tokens) result.tokens = tokens;
  const retryAfterSeconds = cleanNumber(row.retryAfterSeconds);
  if (retryAfterSeconds !== undefined && retryAfterSeconds <= 86_400)
    result.retryAfterSeconds = retryAfterSeconds;
  if (row.source === 'KEY_ENDPOINT') {
    const mapped = mapOpenRouterKeyInfo({
      data: {
        limit: (row.credits as Record<string, unknown> | undefined)?.limit,
        limit_remaining: (row.credits as Record<string, unknown> | undefined)?.remaining,
        limit_reset: (row.credits as Record<string, unknown> | undefined)?.resetInterval,
        usage_daily: row.usageDaily,
        is_free_tier: row.freeTier,
        free_model_daily_requests: row.freeModelDailyRequests,
      },
    });
    if (mapped.credits) result.credits = mapped.credits;
    if (mapped.usageDaily !== undefined) result.usageDaily = mapped.usageDaily;
    if (mapped.freeTier !== undefined) result.freeTier = mapped.freeTier;
    if (mapped.freeModelDailyRequests)
      result.freeModelDailyRequests = mapped.freeModelDailyRequests;
  }
  return result;
}
