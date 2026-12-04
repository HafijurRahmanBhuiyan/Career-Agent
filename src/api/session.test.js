import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCsrfToken, setCsrfToken } from './client.js';
import { endSession, loadSession } from './session.js';

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function storageMock() {
  return { length: 0, clear: vi.fn(), getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), key: vi.fn() };
}

describe('session helpers', () => {
  const fetchMock = vi.fn();
  let localStorageMock;
  let sessionStorageMock;

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    localStorageMock = storageMock();
    sessionStorageMock = storageMock();
    vi.stubGlobal('localStorage', localStorageMock);
    vi.stubGlobal('sessionStorage', sessionStorageMock);
    fetchMock.mockReset();
    setCsrfToken(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('bootstrap stores the CSRF token from /auth/me', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        user: { id: 'u1', email: 'a@b.com', name: 'A', pictureUrl: 'p', role: 'USER' },
        csrfToken: 'csrf-bootstrap',
      }),
    );

    const user = await loadSession();

    expect(user).toEqual({ id: 'u1', email: 'a@b.com', name: 'A', pictureUrl: 'p', role: 'USER' });
    expect(getCsrfToken()).toBe('csrf-bootstrap');
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
    expect(sessionStorageMock.setItem).not.toHaveBeenCalled();
  });

  it('sign-out after reload refreshes token then sends it', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { user: { id: 'u1', email: 'a@b.com', name: 'A', pictureUrl: '', role: 'USER' }, csrfToken: 'csrf-fresh' }))
      .mockResolvedValueOnce(jsonResponse(204, null));

    const confirmed = await endSession();

    expect(confirmed).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/auth/me');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/auth/logout');
    expect(fetchMock.mock.calls[1][1].headers['x-csrf-token']).toBe('csrf-fresh');
    expect(getCsrfToken()).toBeNull();
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
    expect(sessionStorageMock.setItem).not.toHaveBeenCalled();
  });

  it('stale token triggers one refresh and one retry', async () => {
    setCsrfToken('stale-csrf');
    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, { error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: 'r1' } }))
      .mockResolvedValueOnce(jsonResponse(200, { user: { id: 'u1', email: 'a@b.com', name: 'A', pictureUrl: '', role: 'USER' }, csrfToken: 'csrf-refreshed' }))
      .mockResolvedValueOnce(jsonResponse(204, null));

    const confirmed = await endSession();

    expect(confirmed).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/auth/logout');
    expect(fetchMock.mock.calls[0][1].headers['x-csrf-token']).toBe('stale-csrf');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/auth/me');
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/auth/logout');
    expect(fetchMock.mock.calls[2][1].headers['x-csrf-token']).toBe('csrf-refreshed');
    expect(getCsrfToken()).toBeNull();
  });

  it('network failure still clears local state', async () => {
    setCsrfToken('csrf-token');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const confirmed = await endSession();

    expect(confirmed).toBe(false);
    expect(getCsrfToken()).toBeNull();
  });
});
