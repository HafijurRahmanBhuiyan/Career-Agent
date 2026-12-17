import {
  computeDailyWindow,
  effectiveDailyLimit,
  isOpenRouterHost,
  mapOpenRouterKeyInfo,
  parseRateLimitHeaders,
  sanitizeLimitSnapshot,
} from './ai-limits';

describe('AI usage limits helpers', () => {
  it('chooses and caps the effective account limit', () => {
    expect(effectiveDailyLimit(null, 300_000, 5_000_000)).toBe(300_000);
    expect(effectiveDailyLimit(1_000_000, 300_000, 5_000_000)).toBe(1_000_000);
    expect(effectiveDailyLimit(9_000_000, 300_000, 5_000_000)).toBe(5_000_000);
  });

  it('computes a rolling window in timestamp order and ignores rows exactly 24 hours old', () => {
    const now = new Date('2026-12-16T12:00:00.000Z');
    const rows = [
      { createdAt: new Date('2026-12-16T11:00:00.000Z'), inputTokens: 40, outputTokens: 60 },
      { createdAt: new Date('2026-12-15T11:59:59.999Z'), inputTokens: 500, outputTokens: 0 },
      { createdAt: new Date('2026-12-16T10:00:00.000Z'), inputTokens: 20, outputTokens: 30 },
      { createdAt: new Date('2026-12-15T12:00:00.000Z'), inputTokens: 900, outputTokens: 0 },
    ];
    expect(computeDailyWindow(rows, now, 120)).toEqual({
      usedTokens: 150,
      remainingTokens: 0,
      nextReleaseAt: new Date('2026-12-17T10:00:00.000Z'),
      nextReleaseTokens: 50,
      fullResetAt: new Date('2026-12-17T11:00:00.000Z'),
      availableAgainAt: new Date('2026-12-17T10:00:00.000Z'),
    });
  });

  it('handles empty, under-limit, exact-limit, and oversized usage', () => {
    const now = new Date('2026-12-16T12:00:00.000Z');
    expect(computeDailyWindow([], now, 100).availableAgainAt).toBeNull();
    expect(
      computeDailyWindow([{ createdAt: now, inputTokens: 10, outputTokens: 0 }], now, 100)
        .remainingTokens,
    ).toBe(90);
    expect(
      computeDailyWindow([{ createdAt: now, inputTokens: 100, outputTokens: 0 }], now, 100)
        .availableAgainAt,
    ).toEqual(new Date(now.getTime() + 86_400_000));
    expect(
      computeDailyWindow([{ createdAt: now, inputTokens: 500, outputTokens: 0 }], now, 100)
        .availableAgainAt,
    ).toEqual(new Date(now.getTime() + 86_400_000));
  });

  it('parses Groq and OpenAI duration resets and retry-after seconds', () => {
    const parsed = parseRateLimitHeaders({
      'x-ratelimit-limit-requests': '1000',
      'x-ratelimit-remaining-requests': '900',
      'x-ratelimit-reset-requests': '2m59.56s',
      'x-ratelimit-limit-tokens': '18000',
      'x-ratelimit-remaining-tokens': '17997',
      'x-ratelimit-reset-tokens': '120ms',
      'retry-after': '3',
    });
    expect(parsed.requests).toMatchObject({ limit: 1000, remaining: 900 });
    expect(parsed.tokens).toMatchObject({ limit: 18000, remaining: 17997 });
    expect(parsed.retryAfterSeconds).toBe(3);
    expect(parsed.requests?.resetsAt).toBeDefined();
  });

  it('parses Anthropic RFC3339 reset timestamps and Mistral request headers', () => {
    const anthropic = parseRateLimitHeaders({
      'anthropic-ratelimit-requests-limit': '50',
      'anthropic-ratelimit-requests-remaining': '40',
      'anthropic-ratelimit-requests-reset': '2026-12-16T13:00:00Z',
      'anthropic-ratelimit-tokens-limit': '10000',
      'anthropic-ratelimit-tokens-remaining': '9000',
      'anthropic-ratelimit-tokens-reset': '2026-12-16T13:01:00Z',
    });
    expect(anthropic.requests?.limit).toBe(50);
    expect(anthropic.tokens?.limit).toBe(10000);
    const mistral = parseRateLimitHeaders({
      'x-ratelimit-limit-req-minute': '60',
      'x-ratelimit-remaining-req-minute': '59',
    });
    expect(mistral.requests).toEqual({ limit: 60, remaining: 59 });
    expect(
      parseRateLimitHeaders({
        'x-ratelimit-limit-req-second': '5',
        'x-ratelimit-remaining-req-second': '4',
      }).requests,
    ).toEqual({ limit: 5, remaining: 4 });
  });

  it('drops malformed or absurd header values', () => {
    expect(
      parseRateLimitHeaders({
        'x-ratelimit-limit-requests': '999999999999',
        'x-ratelimit-remaining-requests': '-2',
        'retry-after': '999999',
      }),
    ).toEqual({});
    expect(parseRateLimitHeaders({ 'x-ratelimit-limit-tokens': 'n/a' })).toEqual({});
  });

  it('maps only documented OpenRouter fields and ignores deprecated data', () => {
    expect(
      mapOpenRouterKeyInfo({
        data: {
          limit: 100,
          limit_remaining: 74.5,
          limit_reset: 'monthly',
          usage_daily: 25.5,
          is_free_tier: false,
          free_model_daily_requests: { limit: 50, remaining: 12, used: 38 },
          rate_limit: { requests: 99 },
        },
      }),
    ).toEqual({
      credits: { limit: 100, remaining: 74.5, resetInterval: 'monthly' },
      usageDaily: 25.5,
      freeTier: false,
      freeModelDailyRequests: { limit: 50, remaining: 12, used: 38 },
    });
    expect(
      mapOpenRouterKeyInfo({ data: { limit: 5, limit_remaining: 1, limit_reset: null } }),
    ).toEqual({
      credits: { limit: 5, remaining: 1, resetInterval: null },
      usageDaily: undefined,
      freeTier: undefined,
      freeModelDailyRequests: undefined,
    });
  });

  it('accepts only the exact OpenRouter host', () => {
    expect(isOpenRouterHost('https://openrouter.ai/api/v1')).toBe(true);
    for (const url of [
      'https://evilopenrouter.ai',
      'https://openrouter.ai.evil.com',
      'https://notopenrouter.ai',
    ])
      expect(isOpenRouterHost(url)).toBe(false);
  });

  it('sanitizes snapshots to the normalized allowlist', () => {
    expect(
      sanitizeLimitSnapshot({
        source: 'HEADERS',
        capturedAt: '2026-12-16T12:00:00Z',
        requests: { limit: 5, remaining: 3, resetsAt: '2026-12-16T13:00:00Z', header: 'secret' },
        rawHeader: 'secret',
      }),
    ).toEqual({
      source: 'HEADERS',
      capturedAt: '2026-12-16T12:00:00.000Z',
      requests: { limit: 5, remaining: 3, resetsAt: '2026-12-16T13:00:00.000Z' },
    });
  });
});
