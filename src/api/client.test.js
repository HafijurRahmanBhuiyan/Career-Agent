import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, setCsrfToken, setUnauthorizedHandler, ApiError } from './client.js';

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

describe('api client', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    setCsrfToken(null);
    setUnauthorizedHandler(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches same-origin credentials for relative API paths', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { user: null, csrfToken: 'csrf' }));

    const body = await apiFetch('/auth/me');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/auth/me');
    expect(init.credentials).toBe('same-origin');
    expect(body).toEqual({ user: null, csrfToken: 'csrf' });
  });

  it('does not send a CSRF token on GET requests', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { nonce: 'nonce-value' }));

    await apiFetch('/auth/nonce');

    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('GET');
    expect(init.headers['x-csrf-token']).toBeUndefined();
  });

  it('sends the CSRF token on non-GET requests', async () => {
    setCsrfToken('csrf-token-value');
    fetchMock.mockResolvedValue(jsonResponse(200, { user: { id: 'u1' }, csrfToken: 'csrf-token-value' }));

    await apiFetch('/auth/logout', { method: 'POST', body: {} });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/auth/logout');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['x-csrf-token']).toBe('csrf-token-value');
  });

  it('parses the error envelope into an ApiError', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Sign-in failed', requestId: 'req-123' } }),
    );

    const promise = apiFetch('/auth/google', { method: 'POST', body: { credential: 'token' } });

    await expect(promise).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Sign-in failed',
      requestId: 'req-123',
    });
    await expect(promise).rejects.toBeInstanceOf(ApiError);
  });

  it('preserves validation details from the error envelope', async () => {
    const details = [{ field: 'contactEmail', message: 'must be valid' }];
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: { code: 'VALIDATION_ERROR', message: 'Invalid', details } }),
    );

    await expect(apiFetch('/profile', { method: 'PUT', body: {} })).rejects.toMatchObject({
      details,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  it('uses an empty details array when the error envelope has none', async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: { code: 'BAD_REQUEST' } }));
    await expect(apiFetch('/profile', { method: 'PUT', body: {} })).rejects.toMatchObject({
      details: [],
    });
  });

  it('invokes the registered unauthorized handler once per 401 for non-excluded paths', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Unauthorized', requestId: 'req-1' } }),
    );

    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await expect(apiFetch('/jobs')).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not invoke the unauthorized handler for excluded auth paths', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Unauthorized', requestId: 'req-1' } }),
    );

    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await expect(apiFetch('/auth/me')).rejects.toBeInstanceOf(ApiError);
    await expect(apiFetch('/auth/google', { method: 'POST', body: { credential: 'token' } })).rejects.toBeInstanceOf(ApiError);
    await expect(apiFetch('/auth/nonce')).rejects.toBeInstanceOf(ApiError);
    await expect(apiFetch('/auth/logout', { method: 'POST', body: {} })).rejects.toBeInstanceOf(ApiError);
    expect(handler).not.toHaveBeenCalled();
  });

  it('stops invoking the unauthorized handler after unregistering', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Unauthorized', requestId: 'req-1' } }),
    );

    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    setUnauthorizedHandler(null);
    await expect(apiFetch('/jobs')).rejects.toBeInstanceOf(ApiError);
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not treat network failures as unauthorized', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(apiFetch('/auth/me')).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});
