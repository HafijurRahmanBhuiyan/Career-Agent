// Session helpers for the Career Agent frontend.
// - loadSession(): restores a session on bootstrap and stores the CSRF token.
// - endSession(): best-effort server logout with CSRF refresh/retry, and clears CSRF.

import { apiFetch, getCsrfToken, setCsrfToken } from './client.js';

export async function loadSession() {
  try {
    const body = await apiFetch('/auth/me');
    const csrfToken = body?.csrfToken ?? null;
    setCsrfToken(csrfToken);
    return body?.user ?? null;
  } catch {
    setCsrfToken(null);
    return null;
  }
}

async function refreshCsrfToken() {
  const body = await apiFetch('/auth/me');
  const csrfToken = body?.csrfToken ?? null;
  setCsrfToken(csrfToken);
  return csrfToken;
}

export async function endSession() {
  let confirmed = false;
  try {
    if (!getCsrfToken()) {
      try {
        await refreshCsrfToken();
      } catch {
        // No session to refresh; continue to attempt logout below.
      }
    }

    try {
      await apiFetch('/auth/logout', { method: 'POST', body: {} });
      confirmed = true;
    } catch (err) {
      if (err?.statusCode === 403) {
        try {
          await refreshCsrfToken();
          await apiFetch('/auth/logout', { method: 'POST', body: {} });
          confirmed = true;
        } catch {
          confirmed = false;
        }
      } else {
        confirmed = false;
      }
    }
  } finally {
    setCsrfToken(null);
  }
  return confirmed;
}
