import { apiFetch } from './client.js';

const PROVIDER_FIELDS = ['id', 'kind', 'displayName', 'baseUrl', 'model', 'enabled', 'priority', 'hasKey', 'keyLast4', 'status', 'lastErrorCode', 'lastCheckedAt', 'version'];
const CATALOG_FIELDS = ['kind', 'label', 'defaultModel', 'suggestedModels', 'requiresBaseUrl'];
const pick = (value, fields) => Object.fromEntries(fields.filter((field) => value?.[field] !== undefined).map((field) => [field, value[field]]));

export function mapAiProvider(item) {
  return pick(item, PROVIDER_FIELDS);
}

export function mapAiCatalogItem(item) {
  return pick(item, CATALOG_FIELDS);
}

export function mapAiProvidersResponse(response) {
  return {
    items: (response?.items ?? []).map(mapAiProvider),
    catalog: (response?.catalog ?? []).map(mapAiCatalogItem),
    limit: response?.limit ?? 20,
  };
}

export function mapAiLimitsResponse(response) {
  const account = response?.account ?? {};
  return {
    account: { ...account, requestsPerMinute: { ...(account.requestsPerMinute ?? {}) } },
    providers: (response?.providers ?? []).map((item) => ({
      id: item.id, kind: item.kind, displayName: item.displayName, model: item.model,
      enabled: item.enabled, status: item.status, lastErrorCode: item.lastErrorCode,
      usage: { ...(item.usage ?? {}) }, reported: item.reported ? { ...item.reported } : null,
    })),
  };
}

export function formatAiNumber(value) { return new Intl.NumberFormat().format(Number.isFinite(value) ? value : 0); }
export function formatAiPercent(used, limit) { return limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0; }
export function formatAiDuration(seconds) {
  let remaining = Math.max(0, Math.floor(seconds || 0));
  const units = [['h', 3600], ['min', 60], ['s', 1]];
  const parts = [];
  for (const [label, size] of units) { const count = Math.floor(remaining / size); if (count) { parts.push(`${count} ${label}`); remaining %= size; } }
  return parts.slice(0, 2).join(' ') || '0 s';
}
export function formatAiRelativeTime(value, now = Date.now()) {
  if (!value) return 'Never';
  const seconds = Math.max(0, Math.floor((now - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} minutes ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hours ago`;
  return `${Math.floor(seconds / 86400)} days ago`;
}
export function formatAiDate(value) { return value ? new Date(value).toLocaleString() : null; }
export function formatAiRequestCounter(used, limit, resetsInSeconds) {
  const prefix = `Requests this minute: ${formatAiNumber(used)} of ${formatAiNumber(limit)}`;
  return Number(used) === 0 ? prefix : `${prefix} (resets in ${formatAiDuration(resetsInSeconds)})`;
}
export function formatAiTestLatency(latencyMs) {
  const duration = Math.max(0, Number(latencyMs) || 0);
  const text = `Working (${(duration / 1000).toFixed(1)} s)`;
  return duration > 20_000 ? `${text} · Slow (over 20 s)` : text;
}
export function validateDailyTokenLimit(value, max) {
  if (value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1000 || number > max) return `Enter a whole number from 1,000 to ${formatAiNumber(max)}.`;
  return null;
}
export function aiSettingsBody(value) { return { dailyTokenLimit: value === '' || value === null ? null : Number(value) }; }
export function aiReportedLimitLine(reported, now = Date.now()) {
  if (!reported) return 'This provider does not report limits for API keys. Press Test to check.';
  if (reported.credits) {
    const c = reported.credits;
    const credits = c.remaining === undefined ? '' : `Credit: $${c.remaining.toFixed(2)} left${c.limit === undefined ? '' : ` of $${c.limit}`}${c.resetInterval ? ` (resets ${c.resetInterval})` : c.resetInterval === null ? ' (no reset)' : ''}`;
    const free = reported.freeModelDailyRequests;
    return [credits, free ? `free-tier requests today ${formatAiNumber(free.used ?? 0)} of ${formatAiNumber(free.limit ?? 0)}` : '', `as of ${formatAiRelativeTime(reported.capturedAt)}`].filter(Boolean).join(', ');
  }
  const parts = [];
  const capturedAt = reported.capturedAt ? Date.parse(reported.capturedAt) : NaN;
  const snapshotStale = Number.isFinite(capturedAt) && now - capturedAt > 10 * 60 * 1000;
  const windowLine = (name, value) => {
    if (!value) return;
    const resetAt = value.resetsAt ? Date.parse(value.resetsAt) : NaN;
    const resetPassed = Number.isFinite(resetAt) && resetAt < now;
    if (snapshotStale || resetPassed) {
      parts.push(`Last reported ${formatAiRelativeTime(reported.capturedAt, now)} (${formatAiNumber(value.remaining)} of ${formatAiNumber(value.limit)} ${name} were left; the limit window has since reset). Press Test to refresh.`);
      return;
    }
    let resetText = '';
    if (Number.isFinite(resetAt)) {
      const seconds = (resetAt - now) / 1000;
      resetText = seconds < 1 ? ' (resetting now)' : ` (resets in ${formatAiDuration(seconds)})`;
    }
    parts.push(`${formatAiNumber(value.remaining)} of ${formatAiNumber(value.limit)} ${name} left${resetText}`);
  };
  windowLine('requests', reported.requests);
  windowLine('tokens', reported.tokens);
  if (reported.retryAfterSeconds !== undefined) parts.push(`retry after ${formatAiDuration(reported.retryAfterSeconds)}`);
  return parts.length ? `Provider reports: ${parts.join(', ')}, as of ${formatAiRelativeTime(reported.capturedAt)}` : 'This provider does not report limits for API keys. Press Test to check.';
}
export function supportsLimitRefresh(baseUrl) { try { return new URL(baseUrl).hostname.toLowerCase() === 'openrouter.ai'; } catch { return false; } }

export function aiErrorMessage(error) {
  if (error?.code === 'QUOTA_EXCEEDED') return 'No credit or quota';
  if (error?.code === 'MODEL_NOT_ALLOWED') return 'Model not on your plan';
  if (error?.statusCode === 409 || error?.code === 'CONFLICT') return 'Provider settings changed. The list has been refreshed.';
  if (error?.statusCode === 422 || error?.statusCode === 400) {
    const detail = error?.details?.[0];
    return detail?.message ? `${detail.field}: ${detail.message}` : error?.message || 'Check the provider details.';
  }
  if (error?.statusCode === 429) return 'Too many requests. Please wait and try again.';
  if (error?.statusCode === 503) return 'Usage limits are temporarily unavailable. Try again shortly.';
  if (error?.statusCode === 0 || error?.code === 'NETWORK_ERROR') return 'Network error. Check your connection and try again.';
  return error?.message || 'The provider request failed.';
}

function createBody(value) {
  return pick(value, ['kind', 'displayName', 'baseUrl', 'model', 'apiKey', 'enabled']);
}

function updateBody(value) {
  return pick(value, ['version', 'displayName', 'baseUrl', 'model', 'enabled', 'apiKey']);
}

export const aiApi = {
  async list() {
    return mapAiProvidersResponse(await apiFetch('/ai/providers'));
  },
  usage() {
    return apiFetch('/ai/usage');
  },
  async limits() { return mapAiLimitsResponse(await apiFetch('/ai/limits')); },
  updateSettings(value) { return apiFetch('/ai/settings', { method: 'PUT', body: aiSettingsBody(value) }); },
  refreshLimits(id) { return apiFetch(`/ai/providers/${encodeURIComponent(id)}/limits/refresh`, { method: 'POST', body: {} }); },
  async create(value) {
    return mapAiProvider(await apiFetch('/ai/providers', { method: 'POST', body: createBody(value) }));
  },
  async update(id, value) {
    return mapAiProvider(await apiFetch(`/ai/providers/${encodeURIComponent(id)}`, { method: 'PUT', body: updateBody(value) }));
  },
  reorder(ids) {
    return apiFetch('/ai/providers/order', { method: 'PUT', body: { ids: [...ids] } });
  },
  remove(id) {
    return apiFetch(`/ai/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  test(id) {
    return apiFetch(`/ai/providers/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
  },
};
