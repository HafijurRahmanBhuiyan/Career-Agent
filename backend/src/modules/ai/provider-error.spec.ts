import { AiProviderError, mapProviderError, providerFailureCause } from './provider-error';

describe('mapProviderError', () => {
  it.each([
    [{ status: 401 }, 'AUTH_FAILED'],
    [{ status: 403 }, 'AUTH_FAILED'],
    [{ status: 402 }, 'QUOTA_EXCEEDED'],
    [{ status: 402, type: 'billing_no_api_budget_configured', code: '2314' }, 'QUOTA_EXCEEDED'],
    [{ status: 400, error: { code: 'no_api_budget' } }, 'QUOTA_EXCEEDED'],
    [{ status: 403, type: 'payment_required' }, 'QUOTA_EXCEEDED'],
    [{ status: 403, type: 'tier_not_allowed', code: '1910' }, 'MODEL_NOT_ALLOWED'],
    [{ status: 403, error: { code: 'model_not_allowed' } }, 'MODEL_NOT_ALLOWED'],
    [{ status: 429 }, 'RATE_LIMITED'],
    [{ status: 429, error: { code: 'insufficient_quota' } }, 'QUOTA_EXCEEDED'],
    [{ status: 429, error: { type: 'billing_error' } }, 'QUOTA_EXCEEDED'],
    [{ status: 429, error: { type: 'rate_limit_error' } }, 'RATE_LIMITED'],
    [{ status: 429, error: { status: 'RESOURCE_EXHAUSTED' } }, 'QUOTA_EXCEEDED'],
    [
      {
        status: 400,
        error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] },
      },
      'AUTH_FAILED',
    ],
    [{ status: 401, error: { type: 'authentication_error' } }, 'AUTH_FAILED'],
    [{ status: 404, error: { type: 'not_found_error' } }, 'MODEL_NOT_FOUND'],
    [{ status: 529, error: { type: 'overloaded_error' } }, 'PROVIDER_ERROR'],
    [{ status: 400, error: { type: 'invalid_request_error' } }, 'BAD_REQUEST'],
    [{ status: 404 }, 'MODEL_NOT_FOUND'],
    [{ code: 'model_not_found' }, 'MODEL_NOT_FOUND'],
    [{ status: 400 }, 'BAD_REQUEST'],
    [{ status: 503 }, 'PROVIDER_ERROR'],
    [{ name: 'AbortError' }, 'TIMEOUT'],
    [{ code: 'UND_ERR_CONNECT_TIMEOUT' }, 'NETWORK'],
    [{ code: 'ETIMEDOUT' }, 'NETWORK'],
    [{ code: 'ECONNRESET' }, 'NETWORK'],
    [{ code: 'ECONNREFUSED' }, 'NETWORK'],
    [{ code: 'ENOTFOUND' }, 'NETWORK'],
    [{ code: 'EAI_AGAIN' }, 'NETWORK'],
    [{ code: 'UND_ERR_SOCKET' }, 'NETWORK'],
    [{ code: 'ERR_INVALID_IP_ADDRESS' }, 'NETWORK'],
    [new TypeError('fetch failed'), 'NETWORK'],
    [
      new Error('wrapper', { cause: new Error('nested', { cause: { code: 'ECONNREFUSED' } }) }),
      'NETWORK',
    ],
    [new Error('wrapper', { cause: new AiProviderError('BLOCKED_URL') }), 'BLOCKED_URL'],
    [{}, 'UNKNOWN'],
  ])('maps provider failure shapes to safe internal codes', (error, expected) => {
    expect(mapProviderError(error)).toBe(expected);
  });

  it('maps abort and timeout causes to TIMEOUT', () => {
    expect(mapProviderError(new Error('wrapper', { cause: { name: 'AbortError' } }))).toBe(
      'TIMEOUT',
    );
    expect(mapProviderError({ code: 'UND_ERR_HEADERS_TIMEOUT' })).toBe('TIMEOUT');
  });

  it('extracts only safe name and code fields from the deepest cause for diagnostics', () => {
    const failure = new Error('provider output must not be logged', {
      cause: Object.assign(new Error('private socket detail'), { code: 'ECONNREFUSED' }),
    });
    expect(providerFailureCause(failure)).toEqual({
      causeName: 'Error',
      causeCode: 'ECONNREFUSED',
      httpStatus: null,
      providerStatus: null,
    });
    expect(JSON.stringify(providerFailureCause(failure))).not.toContain('private socket detail');
  });

  it('extracts safe HTTP and structured provider status diagnostics', () => {
    const failure = new AiProviderError('MODEL_NOT_FOUND', undefined, {
      httpStatus: 404,
      providerStatus: 'NOT_FOUND',
    });
    expect(providerFailureCause(failure)).toEqual({
      causeName: 'AiProviderError',
      causeCode: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      providerStatus: 'NOT_FOUND',
    });
  });
});
