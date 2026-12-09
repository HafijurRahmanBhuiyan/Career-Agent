import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiDownload, setUnauthorizedHandler } from './client.js';

describe('apiDownload', () => {
  afterEach(() => { vi.unstubAllGlobals(); setUnauthorizedHandler(null); });

  it('returns a blob and filename with same-origin credentials', async () => {
    const blob = new Blob(['%PDF-']);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(blob), headers: { get: () => 'attachment; filename="resume.pdf"' } });
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiDownload('/cvs/cv-1/pdf')).resolves.toEqual({ blob, filename: 'resume.pdf' });
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/cvs/cv-1/pdf', expect.objectContaining({ credentials: 'same-origin', headers: {} }));
  });

  it('prefers the UTF-8 extended filename and handles absent and malformed headers', async () => {
    const blob = new Blob(['%PDF-']);
    const response = (header) => ({ ok: true, blob: () => Promise.resolve(blob), headers: { get: () => header } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response("attachment; filename=\"fallback.pdf\"; filename*=UTF-8''M%C3%A9tier.pdf")).mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response("attachment; filename*=UTF-8''%E0%A4%A; filename=\"fallback.pdf\"")));
    await expect(apiDownload('/cv')).resolves.toMatchObject({ filename: 'Métier.pdf' });
    await expect(apiDownload('/cv')).resolves.toMatchObject({ filename: null });
    await expect(apiDownload('/cv')).resolves.toMatchObject({ filename: 'fallback.pdf' });
  });

  it('parses the JSON error envelope on failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, json: () => Promise.resolve({ error: { code: 'RATE_LIMITED', message: 'slow down', requestId: 'req', details: [{ field: 'pdf' }] } }) }));
    await expect(apiDownload('/cvs/cv-1/pdf')).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED', message: 'slow down', requestId: 'req', details: [{ field: 'pdf' }] });
  });

  it('runs the normal unauthorized handler on a 401 response', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, json: () => Promise.resolve({ error: { code: 'UNAUTHORIZED', message: 'Sign in' } }) }));
    await expect(apiDownload('/cvs/cv-1/pdf')).rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' });
    expect(handler).toHaveBeenCalledOnce();
  });
});
