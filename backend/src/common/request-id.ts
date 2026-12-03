import { randomUUID } from 'node:crypto';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function resolveRequestId(
  incoming: string | string[] | undefined,
  generate: () => string = randomUUID,
): string {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;

  if (candidate !== undefined && REQUEST_ID_PATTERN.test(candidate)) {
    return candidate;
  }

  return generate();
}

export function isValidRequestId(value: string): boolean {
  return REQUEST_ID_PATTERN.test(value);
}
