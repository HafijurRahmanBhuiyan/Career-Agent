import { classifyGithubBodyFailure, classifyGithubHttpResponse } from './github-response';

describe('GitHub analysis response classification', () => {
  it.each([404, 301, 302, 307, 308, 451, 403])(
    'permanently rejects fatal head response %s',
    (status) => {
      expect(classifyGithubHttpResponse('head', status, new Headers())).toEqual({
        action: 'fail',
        code: 'REPO_UNAVAILABLE',
        retryable: false,
      });
    },
  );

  it.each(['head', 'tree'] as const)('classifies empty %s responses as permanent', (stage) => {
    expect(classifyGithubHttpResponse(stage, 409, new Headers())).toEqual({
      action: 'fail',
      code: 'REPO_EMPTY',
      retryable: false,
    });
  });

  it('classifies auth, exhausted rate limits, server errors, and optional content responses', () => {
    expect(classifyGithubHttpResponse('tree', 401, new Headers())).toMatchObject({
      code: 'INTEGRATION_REAUTH_REQUIRED',
      retryable: false,
    });
    expect(
      classifyGithubHttpResponse('files', 403, new Headers({ 'x-ratelimit-remaining': '0' })),
    ).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(
      classifyGithubHttpResponse('files', 403, new Headers({ 'retry-after': '5' })),
    ).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(classifyGithubHttpResponse('tree', 429, new Headers())).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(classifyGithubHttpResponse('tree', 500, new Headers())).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    for (const status of [403, 404, 409, 422])
      expect(classifyGithubHttpResponse('files', status, new Headers())).toEqual({
        action: 'skip',
      });
    for (const status of [403, 404, 409])
      expect(classifyGithubHttpResponse('readme', status, new Headers())).toEqual({
        action: 'skip',
      });
    expect(classifyGithubHttpResponse('languages', 404, new Headers())).toEqual({ action: 'skip' });
  });

  it('retries timeout/network failures while skipping unreadable optional bodies', () => {
    expect(classifyGithubBodyFailure('files', 'TIMEOUT')).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(classifyGithubBodyFailure('tree', 'NETWORK')).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(classifyGithubBodyFailure('files', 'TOO_LARGE')).toEqual({ action: 'skip' });
    expect(classifyGithubBodyFailure('readme', 'INVALID_RESPONSE')).toEqual({ action: 'skip' });
    expect(classifyGithubBodyFailure('tree', 'INVALID_RESPONSE')).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
  });
});
