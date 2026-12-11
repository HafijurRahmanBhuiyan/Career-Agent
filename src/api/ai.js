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

export function aiErrorMessage(error) {
  if (error?.code === 'QUOTA_EXCEEDED') return 'No credit or quota';
  if (error?.code === 'MODEL_NOT_ALLOWED') return 'Model not on your plan';
  if (error?.statusCode === 409 || error?.code === 'CONFLICT') return 'Provider settings changed. The list has been refreshed.';
  if (error?.statusCode === 422 || error?.statusCode === 400) {
    const detail = error?.details?.[0];
    return detail?.message ? `${detail.field}: ${detail.message}` : error?.message || 'Check the provider details.';
  }
  if (error?.statusCode === 429) return 'Too many requests. Please wait and try again.';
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
