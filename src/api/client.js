// Thin fetch wrapper for the Career Agent HTTP API.
// All requests use same-origin credentials (session cookie) and send the
// in-memory CSRF token on non-GET requests.

export const API_BASE_PATH = '/api/v1';

export class ApiError extends Error {
  constructor(statusCode, code, message, requestId, details = []) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.message = message;
    this.requestId = requestId ?? null;
    this.details = Array.isArray(details) ? details : [];
  }
}

// In-memory only CSRF token store. Never persisted to localStorage/sessionStorage.
let csrfToken = null;

export function setCsrfToken(token) {
  csrfToken = token ?? null;
}

export function getCsrfToken() {
  return csrfToken;
}

const UNAUTHORIZED_HANDLER_EXCLUDED_PATHS = new Set([
  '/auth/me',
  '/auth/google',
  '/auth/nonce',
  '/auth/logout',
]);

let unauthorizedHandler = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

function isUnauthorizedHandlerExcludedPath(path) {
  const bare = path.replace(/^\/api\/v1/, '');
  const normalized = bare.startsWith('/') ? bare : `/${bare}`;
  const key = normalized.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  return UNAUTHORIZED_HANDLER_EXCLUDED_PATHS.has(key);
}

async function request(path, { method = 'GET', body, keepalive = false } = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const upperMethod = method.toUpperCase();
  const hasBody = body !== undefined && body !== null;
  const headers = {};
  if (hasBody) headers['content-type'] = 'application/json';
  if (upperMethod !== 'GET') headers['x-csrf-token'] = csrfToken ?? '';
  let response;
  try {
    response = await fetch(`${API_BASE_PATH}${normalizedPath}`, {
      method: upperMethod,
      credentials: 'same-origin',
      headers,
      keepalive,
      body: hasBody ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error', null);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload && payload.error) || {};
    const code = error.code || 'REQUEST_FAILED';
    const message = error.message || 'Request failed';
    const requestId = error.requestId || null;
    const details = Array.isArray(error.details) ? error.details : [];
    if (response.status === 401 && !isUnauthorizedHandlerExcludedPath(normalizedPath)) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, code, message, requestId, details);
  }
  return payload;
}

// Public API used by the auth context and pages.
export async function apiFetch(path, options = {}) {
  const { method, body, keepalive } = options;
  return request(path, { method, body, keepalive });
}

function parseContentDispositionFilename(value) {
  if (typeof value !== 'string') return null;
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8''([^;]*)/i.exec(value);
  if (extended) {
    try {
      const filename = decodeURIComponent(extended[1].trim());
      if (filename) return filename;
    } catch {
      // Use the quoted fallback if a malformed extended filename was also supplied.
    }
  }
  const quoted = /(?:^|;)\s*filename\s*=\s*"([^"]*)"/i.exec(value);
  return quoted?.[1] || null;
}

export async function apiDownload(path) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const headers = {};
  let response;
  try {
    response = await fetch(`${API_BASE_PATH}${normalizedPath}`, {
      method: 'GET', credentials: 'same-origin', headers,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error', null);
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const error = (payload && payload.error) || {};
    if (response.status === 401 && !isUnauthorizedHandlerExcludedPath(normalizedPath)) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, error.code || 'REQUEST_FAILED', error.message || 'Request failed', error.requestId || null, error.details);
  }
  return {
    blob: await response.blob(),
    filename: parseContentDispositionFilename(response.headers?.get?.('content-disposition')),
  };
}
