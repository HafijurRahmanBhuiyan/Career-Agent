export type SafeHttpFailureCode =
  'TIMEOUT' | 'UNAVAILABLE' | 'NETWORK' | 'TOO_LARGE' | 'INVALID_RESPONSE';

export class SafeHttpError extends Error {
  constructor(readonly code: SafeHttpFailureCode) {
    super(code);
    this.name = 'SafeHttpError';
  }
}

function isTimeoutFailure(error: unknown): boolean {
  let current: unknown = error;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 5 && current && !visited.has(current); depth += 1) {
    visited.add(current);
    if (typeof current !== 'object') break;
    const failure = current as { name?: unknown; code?: unknown; cause?: unknown };
    if (
      ['TimeoutError', 'AbortError'].includes(String(failure.name)) ||
      [
        'ABORT_ERR',
        'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT',
        'UND_ERR_CONNECT_TIMEOUT',
        'ETIMEDOUT',
      ].includes(String(failure.code))
    )
      return true;
    current = failure.cause;
  }
  return false;
}

export async function safeFetch(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  redirect: RequestRedirect = 'error',
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      redirect,
    });
  } catch (error) {
    throw new SafeHttpError(isTimeoutFailure(error) ? 'TIMEOUT' : 'UNAVAILABLE');
  }
}

export async function readJsonLimited(response: Response, maxBytes: number): Promise<unknown> {
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!type.includes('application/json')) throw new SafeHttpError('INVALID_RESPONSE');
  if (!response.body) throw new SafeHttpError('INVALID_RESPONSE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    let part: ReadableStreamReadResult<Uint8Array>;
    try {
      part = await reader.read();
    } catch (error) {
      throw new SafeHttpError(isTimeoutFailure(error) ? 'TIMEOUT' : 'NETWORK');
    }
    if (part.done) break;
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new SafeHttpError('TOO_LARGE');
    }
    chunks.push(part.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new SafeHttpError('INVALID_RESPONSE');
  }
}
