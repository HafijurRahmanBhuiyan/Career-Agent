import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aiApi, aiErrorMessage, mapAiProvider, mapAiProvidersResponse } from './ai.js';
import { ERROR_LABEL } from '../pages/Providers.js';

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
});
