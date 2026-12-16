import type { AnalysisFailureCode } from './analysis-errors';

export type GithubRequestStage = 'head' | 'languages' | 'readme' | 'tree' | 'files';

export type GithubResponseClassification =
  { action: 'skip' } | { action: 'fail'; code: AnalysisFailureCode; retryable: boolean };

export function classifyGithubHttpResponse(
  stage: GithubRequestStage,
  status: number,
  headers: Pick<Headers, 'get' | 'has'>,
): GithubResponseClassification {
  if (status === 401)
    return { action: 'fail', code: 'INTEGRATION_REAUTH_REQUIRED', retryable: false };

  const rateLimited =
    status === 429 ||
    (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')));
  if (rateLimited || status >= 500)
    return { action: 'fail', code: 'UPSTREAM_UNAVAILABLE', retryable: true };

  if (stage === 'head' || stage === 'tree') {
    if (status === 409) return { action: 'fail', code: 'REPO_EMPTY', retryable: false };
    if ([301, 302, 307, 308, 404, 451].includes(status) || (status >= 400 && status < 500))
      return { action: 'fail', code: 'REPO_UNAVAILABLE', retryable: false };
    if (status >= 300 && status < 400)
      return { action: 'fail', code: 'REPO_UNAVAILABLE', retryable: false };
  } else if ((status >= 400 && status < 500) || (status >= 300 && status < 400)) {
    return { action: 'skip' };
  }

  return { action: 'fail', code: 'UPSTREAM_UNAVAILABLE', retryable: true };
}

export function classifyGithubBodyFailure(
  stage: GithubRequestStage,
  code: 'TIMEOUT' | 'NETWORK' | 'TOO_LARGE' | 'INVALID_RESPONSE' | 'UNAVAILABLE',
): GithubResponseClassification {
  if (code === 'TIMEOUT' || code === 'NETWORK' || code === 'UNAVAILABLE')
    return { action: 'fail', code: 'UPSTREAM_UNAVAILABLE', retryable: true };
  if (stage === 'files' || stage === 'readme' || stage === 'languages') return { action: 'skip' };
  return { action: 'fail', code: 'UPSTREAM_UNAVAILABLE', retryable: true };
}
