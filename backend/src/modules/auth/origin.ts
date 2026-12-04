const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requiresOriginCheck(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export function isOriginAllowed(
  origin: string | string[] | undefined,
  expectedOrigin: string,
): boolean {
  return typeof origin === 'string' && origin === expectedOrigin;
}
