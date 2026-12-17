import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aiApi, aiErrorMessage, aiReportedLimitLine, aiSettingsBody, formatAiDuration, formatAiNumber, formatAiPercent, formatAiRelativeTime, formatAiRequestCounter, formatAiTestLatency, mapAiLimitsResponse, mapAiProvider, mapAiProvidersResponse, supportsLimitRefresh, validateDailyTokenLimit } from './ai.js';
import { ERROR_LABEL, providerProblemLine } from '../pages/Providers.js';

vi.mock('./client.js', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from './client.js';

describe('AI API adapter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('maps catalog and provider items without retaining key material', () => {
    const response = mapAiProvidersResponse({
      items: [{ id: 'one', kind: 'OPENAI', displayName: 'OpenAI', apiKey: 'secret', apiKeyEnc: 'cipher', hasKey: true, keyLast4: 'cret' }],
      catalog: [{ kind: 'OPENAI', label: 'OpenAI', defaultModel: 'model', suggestedModels: ['other'], requiresBaseUrl: false, secret: 'ignored' }],
    });
    expect(response.items[0]).toEqual({ id: 'one', kind: 'OPENAI', displayName: 'OpenAI', hasKey: true, keyLast4: 'cret' });
    expect(response.catalog[0]).toEqual({ kind: 'OPENAI', label: 'OpenAI', defaultModel: 'model', suggestedModels: ['other'], requiresBaseUrl: false });
    expect(JSON.stringify(response)).not.toContain('secret');
    expect(JSON.stringify(response)).not.toContain('cipher');
    expect(mapAiProvider({ apiKey: 'secret', apiKeyEnc: 'cipher' })).toEqual({});
  });

  it('sends only supported create and update fields and returns sanitized results', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'one', kind: 'OPENAI', apiKey: 'secret', apiKeyEnc: 'cipher', hasKey: true });
    const saved = await aiApi.create({ kind: 'OPENAI', apiKey: 'secret-key', extra: 'drop' });
    expect(apiFetch).toHaveBeenLastCalledWith('/ai/providers', {
      method: 'POST',
      body: { kind: 'OPENAI', apiKey: 'secret-key' },
    });
    expect(saved).toEqual({ id: 'one', kind: 'OPENAI', hasKey: true });
    expect(JSON.stringify(saved)).not.toContain('secret-key');

    apiFetch.mockResolvedValueOnce({ id: 'one', kind: 'OPENAI', apiKey: 'secret', apiKeyEnc: 'cipher' });
    await aiApi.update('one', { version: 1, displayName: 'OpenAI', model: 'm', enabled: true, extra: 'drop' });
    expect(apiFetch).toHaveBeenLastCalledWith('/ai/providers/one', {
      method: 'PUT',
      body: { version: 1, displayName: 'OpenAI', model: 'm', enabled: true },
    });
  });

  it('maps common API and network errors to clear notices', () => {
    expect(aiErrorMessage({ code: 'QUOTA_EXCEEDED' })).toBe('No credit or quota');
    expect(ERROR_LABEL.QUOTA_EXCEEDED).toBe('No credit or quota');
    expect(aiErrorMessage({ code: 'MODEL_NOT_ALLOWED' })).toBe('Model not on your plan');
    expect(ERROR_LABEL.MODEL_NOT_ALLOWED).toBe('Model not on your plan');
    expect(aiErrorMessage({ statusCode: 409 })).toContain('refreshed');
    expect(aiErrorMessage({ statusCode: 422, details: [{ field: 'baseUrl', message: 'blocked' }] })).toBe('baseUrl: blocked');
    expect(aiErrorMessage({ statusCode: 429 })).toContain('wait');
    expect(aiErrorMessage({ statusCode: 0 })).toContain('Network error');
  });

  it('maps usage responses without exposing unrecognized properties', () => {
    const mapped = mapAiLimitsResponse({ account: { dailyTokenLimit: 300000 }, providers: [{ id: 'p', displayName: 'Provider', apiKey: 'secret', reported: { source: 'HEADERS' } }] });
    expect(mapped.account.dailyTokenLimit).toBe(300000);
    expect(mapped.providers[0].apiKey).toBeUndefined();
    expect(JSON.stringify(mapped)).not.toContain('secret');
  });

  it('formats counts, durations, relative times, and percentages', () => {
    expect(formatAiNumber(84200)).toBe(new Intl.NumberFormat().format(84200));
    expect(formatAiDuration(179)).toBe('2 min 59 s');
    expect(formatAiRelativeTime('2026-12-16T11:58:00Z', Date.parse('2026-12-16T12:00:00Z'))).toBe('2 minutes ago');
    expect(formatAiPercent(84200, 300000)).toBe(28);
  });

  it('omits the minute reset countdown when no requests were used', () => {
    expect(formatAiRequestCounter(0, 20, 0)).toBe('Requests this minute: 0 of 20');
    expect(formatAiRequestCounter(3, 20, 41)).toBe('Requests this minute: 3 of 20 (resets in 41 s)');
  });

  it('formats successful provider test latency and marks tests over twenty seconds slow', () => {
    expect(formatAiTestLatency(1200)).toBe('Working (1.2 s)');
    expect(formatAiTestLatency(20000)).toBe('Working (20.0 s)');
    expect(formatAiTestLatency(20500)).toBe('Working (20.5 s) · Slow (over 20 s)');
  });

  it('keeps provider windows current at ten minutes, then marks old snapshots stale', () => {
    vi.useFakeTimers();
    try {
      const now = Date.parse('2026-12-17T12:00:00Z');
      vi.setSystemTime(now);
      const reported = {
        source: 'HEADERS', capturedAt: new Date(now - 10 * 60 * 1000).toISOString(),
        requests: { limit: 100, remaining: 91, resetsAt: new Date(now + 60_000).toISOString() },
      };
      expect(aiReportedLimitLine(reported)).toContain('91 of 100 requests left');
      vi.setSystemTime(now + 1);
      expect(aiReportedLimitLine(reported)).toContain('Last reported 10 minutes ago (91 of 100 requests were left; the limit window has since reset). Press Test to refresh.');
    } finally { vi.useRealTimers(); }
  });

  it('marks a reported window stale just after reset and says resetting now under one second', () => {
    vi.useFakeTimers();
    try {
      const now = Date.parse('2026-12-17T12:00:00Z');
      vi.setSystemTime(now);
      const reported = {
        source: 'HEADERS', capturedAt: new Date(now).toISOString(),
        tokens: { limit: 8000, remaining: 4570, resetsAt: new Date(now + 999).toISOString() },
      };
      expect(aiReportedLimitLine(reported)).toContain('4,570 of 8,000 tokens left (resetting now)');
      vi.setSystemTime(now + 1000);
      expect(aiReportedLimitLine(reported)).toContain('Last reported just now (4,570 of 8,000 tokens were left; the limit window has since reset). Press Test to refresh.');
    } finally { vi.useRealTimers(); }
  });

  it('shows the most recent problem only when provider failures were recorded', () => {
    expect(providerProblemLine({ lastErrorCode: 'RATE_LIMITED', usage: { failures24h: 0 } })).toBeNull();
    expect(providerProblemLine({ lastErrorCode: 'RATE_LIMITED', usage: { failures24h: 1 } })).toBe('Most recent problem: Rate limited');
    expect(ERROR_LABEL.RATE_LIMITED).toBe('Rate limited');
  });

  it('maps provider limit states and validates settings payloads', () => {
    expect(aiReportedLimitLine(null)).toContain('does not report limits');
    const capturedAt = new Date().toISOString();
    expect(aiReportedLimitLine({ source: 'HEADERS', capturedAt, requests: { limit: 20, remaining: 0 } })).toContain('0 of 20 requests left');
    expect(aiReportedLimitLine({ source: 'KEY_ENDPOINT', capturedAt, credits: { limit: 100, remaining: 74.5, resetInterval: 'monthly' }, freeModelDailyRequests: { used: 38, limit: 50 } })).toContain('Credit: $74.50 left of $100 (resets monthly)');
    expect(validateDailyTokenLimit('999', 5000000)).toContain('1,000');
    expect(validateDailyTokenLimit('1000.5', 5000000)).toContain('whole number');
    expect(validateDailyTokenLimit('300000', 5000000)).toBeNull();
    expect(aiSettingsBody('')).toEqual({ dailyTokenLimit: null });
    expect(aiSettingsBody('12000')).toEqual({ dailyTokenLimit: 12000 });
    expect(supportsLimitRefresh('https://openrouter.ai/api/v1')).toBe(true);
    expect(supportsLimitRefresh('https://openrouter.ai.evil.com')).toBe(false);
  });

  it('sends the budget and refresh requests to their dedicated endpoints', async () => {
    await aiApi.updateSettings(null);
    expect(apiFetch).toHaveBeenLastCalledWith('/ai/settings', { method: 'PUT', body: { dailyTokenLimit: null } });
    await aiApi.refreshLimits('provider-id');
    expect(apiFetch).toHaveBeenLastCalledWith('/ai/providers/provider-id/limits/refresh', { method: 'POST', body: {} });
  });
});
