export const AI_PROVIDER_ERROR_CODES = [
  'AUTH_FAILED',
  'QUOTA_EXCEEDED',
  'MODEL_NOT_ALLOWED',
  'RATE_LIMITED',
  'MODEL_NOT_FOUND',
  'BAD_REQUEST',
  'PROVIDER_ERROR',
  'TIMEOUT',
  'NETWORK',
  'BLOCKED_URL',
  'UNKNOWN',
] as const;

export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number];

export interface AiProviderErrorDiagnostics {
  httpStatus?: number | null;
  providerStatus?: string | null;
}

export class AiProviderError extends Error {
  constructor(
    readonly code: AiProviderErrorCode,
    cause?: unknown,
    diagnostics: AiProviderErrorDiagnostics = {},
  ) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = 'AiProviderError';
    this.httpStatus = diagnostics.httpStatus ?? null;
    this.providerStatus = diagnostics.providerStatus ?? null;
  }

  readonly httpStatus: number | null;
  readonly providerStatus: string | null;
}

interface ErrorFields {
  status?: number;
  statusName?: string;
  httpStatus?: number;
  providerStatus?: string;
  code?: string;
  type?: string;
  reason?: string;
  name?: string;
  cause?: unknown;
  error?: unknown;
  details?: unknown;
}

function errorFields(error: unknown): ErrorFields {
  if (typeof error !== 'object' || error === null) return {};
  const value = error as {
    status?: unknown;
    statusCode?: unknown;
    httpStatus?: unknown;
    providerStatus?: unknown;
    code?: unknown;
    errorCode?: unknown;
    type?: unknown;
    reason?: unknown;
    name?: unknown;
    cause?: unknown;
    error?: unknown;
    details?: unknown;
  };
  const status = typeof value.status === 'number' ? value.status : value.statusCode;
  return {
    status: typeof status === 'number' ? status : undefined,
    statusName: typeof value.status === 'string' ? value.status : undefined,
    httpStatus: typeof value.httpStatus === 'number' ? value.httpStatus : undefined,
    providerStatus: typeof value.providerStatus === 'string' ? value.providerStatus : undefined,
    code:
      typeof value.code === 'string'
        ? value.code
        : typeof value.errorCode === 'string'
          ? value.errorCode
          : undefined,
    type: typeof value.type === 'string' ? value.type : undefined,
    reason: typeof value.reason === 'string' ? value.reason : undefined,
    name: typeof value.name === 'string' ? value.name : undefined,
    cause: value.cause,
    error: value.error,
    details: value.details,
  };
}

function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (current !== undefined && current !== null && chain.length < 5 && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    current = errorFields(current).cause;
  }
  return chain;
}

function structuredErrorNodes(error: unknown): unknown[] {
  const nodes: unknown[] = [];
  const queue: Array<{ value: unknown; depth: number }> = [{ value: error, depth: 0 }];
  const seen = new Set<unknown>();
  while (queue.length > 0 && nodes.length < 32) {
    const current = queue.shift();
    if (current === undefined || current.depth > 5 || seen.has(current.value)) continue;
    seen.add(current.value);
    nodes.push(current.value);
    const fields = errorFields(current.value);
    for (const nested of [fields.cause, fields.error]) {
      if (nested !== undefined && nested !== null) {
        queue.push({ value: nested, depth: current.depth + 1 });
      }
    }
    if (Array.isArray(fields.details)) {
      for (const detail of fields.details) {
        queue.push({ value: detail, depth: current.depth + 1 });
      }
    }
  }
  return nodes;
}

const QUOTA_MARKERS = [
  'insufficient_quota',
  'billing',
  'quota_exceeded',
  'resource_exhausted',
  'usage_limit',
  'payment_required',
  'out_of_credits',
];

const AUTH_MARKERS = [
  'authentication_error',
  'invalid_api_key',
  'api_key_invalid',
  'unauthenticated',
  'invalid_credentials',
  'authentication_failed',
];

const MODEL_NOT_ALLOWED_MARKERS = [
  'tier_not_allowed',
  'model_not_allowed',
  'plan_not_allowed',
  'plan_required',
  'permission_denied',
  'insufficient_permissions',
];

export function providerFailureCause(error: unknown): {
  causeName: string | null;
  causeCode: string | null;
  httpStatus: number | null;
  providerStatus: string | null;
} {
  const chain = causeChain(error);
  const cause = chain.length > 1 ? chain[chain.length - 1] : chain[0];
  const fields = errorFields(cause);
  const allFields = structuredErrorNodes(error).map(errorFields);
  const httpStatus =
    allFields.find((item) => item.httpStatus !== undefined)?.httpStatus ??
    allFields.find((item) => item.status !== undefined)?.status ??
    null;
  const providerStatus =
    allFields.find((item) => item.providerStatus !== undefined)?.providerStatus ??
    allFields.find((item) => item.statusName !== undefined)?.statusName ??
    null;
  return {
    causeName: fields.name ?? null,
    causeCode: fields.code ?? null,
    httpStatus,
    providerStatus,
  };
}

export function mapProviderError(error: unknown): AiProviderErrorCode {
  const nodes = structuredErrorNodes(error);
  const providerError = nodes.find(
    (item): item is AiProviderError => item instanceof AiProviderError,
  );
  if (providerError !== undefined) return providerError.code;

  const fields = nodes.map(errorFields);
  const tokens = fields.flatMap(({ code, type, reason, statusName }) =>
    [code, type, reason, statusName].filter((value): value is string => value !== undefined),
  );
  const normalizedTokens = tokens.map((value) => value.toLowerCase());
  const hasStatus = (status: number) => fields.some((item) => item.status === status);
  const hasUndiciFetchFailure = nodes.some(
    (item) => item instanceof TypeError && item.message === 'fetch failed',
  );

  if (
    hasStatus(402) ||
    normalizedTokens.some((token) =>
      ['billing_no_api_budget_configured', 'payment_required', 'no_api_budget'].some((marker) =>
        token.includes(marker),
      ),
    )
  ) {
    return 'QUOTA_EXCEEDED';
  }
  if (
    hasStatus(429) &&
    normalizedTokens.some((token) => QUOTA_MARKERS.some((marker) => token.includes(marker)))
  ) {
    return 'QUOTA_EXCEEDED';
  }
  if (
    hasStatus(403) &&
    normalizedTokens.some((token) =>
      MODEL_NOT_ALLOWED_MARKERS.some((marker) => token.includes(marker)),
    )
  ) {
    return 'MODEL_NOT_ALLOWED';
  }
  if (normalizedTokens.some((token) => AUTH_MARKERS.some((marker) => token.includes(marker)))) {
    return 'AUTH_FAILED';
  }

  for (const { status, code, name } of fields) {
    if (
      name === 'AbortError' ||
      name === 'TimeoutError' ||
      ['UND_ERR_HEADERS_TIMEOUT', 'TIMEOUT'].includes(code ?? '')
    ) {
      return 'TIMEOUT';
    }
    if (
      [
        'ECONNREFUSED',
        'ENOTFOUND',
        'ECONNRESET',
        'EAI_AGAIN',
        'ETIMEDOUT',
        'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_SOCKET',
        'ERR_INVALID_IP_ADDRESS',
        'EHOSTUNREACH',
        'UND_ERR_CONNECT',
      ].includes(code ?? '')
    ) {
      return 'NETWORK';
    }
    if (status === 401 || status === 403) return 'AUTH_FAILED';
    if (status === 429) return 'RATE_LIMITED';
    if (status === 404) return 'MODEL_NOT_FOUND';
    if (
      normalizedTokens.some(
        (token) => token.includes('model_not_found') || token.includes('model_not_available'),
      )
    ) {
      return 'MODEL_NOT_FOUND';
    }
    if (status === 400) return 'BAD_REQUEST';
    if (status !== undefined && status >= 500) return 'PROVIDER_ERROR';
  }
  if (hasUndiciFetchFailure) return 'NETWORK';
  return 'UNKNOWN';
}
