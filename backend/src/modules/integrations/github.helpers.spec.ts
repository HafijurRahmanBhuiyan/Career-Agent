import {
  buildGithubAuthorizeUrl,
  expectedGithubIssuer,
  githubIssuerMatches,
  githubHasNextPage,
  normalizeGithubRepo,
  normalizeSelectionIds,
  parseGithubCallbackQuery,
  parseGithubScopes,
  scopesAreAllowed,
  toGithubRepoItem,
} from './github.helpers';

describe('GitHub OAuth and repository helpers', () => {
  it('builds the exact authorize URL with state and S256 PKCE and without scope', () => {
    const url = new URL(
      buildGithubAuthorizeUrl(
        'https://github.com',
        'client-id',
        'https://career.example/api/v1/integrations/github/callback',
        'state-value',
        'challenge-value',
      ),
    );
    expect(url.origin).toBe('https://github.com');
    expect(url.pathname).toBe('/login/oauth/authorize');
    const parameters = Object.fromEntries([...url.searchParams].filter(([key]) => key !== 'state'));
    expect(parameters).toEqual({
      client_id: 'client-id',
      redirect_uri: 'https://career.example/api/v1/integrations/github/callback',
      code_challenge: 'challenge-value',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('state') === 'state-value').toBe(true);
    expect(url.searchParams.has('scope')).toBe(false);
  });

  it('accepts only empty and read:user token scopes', () => {
    expect(parseGithubScopes('')).toEqual([]);
    expect(parseGithubScopes('read:user')).toEqual(['read:user']);
    expect(scopesAreAllowed(['read:user'])).toBe(true);
    expect(scopesAreAllowed(['repo'])).toBe(false);
    expect(parseGithubScopes({})).toBeNull();
  });

  it('parses only known callback parameters and ignores unknown parameters', () => {
    expect(
      parseGithubCallbackQuery(
        '?code=one&state=two&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth&noise=x',
      ),
    ).toEqual({
      code: 'one',
      state: 'two',
      iss: 'https://github.com/login/oauth',
    });
  });

  it('rejects oversized or repeated callback parameters', () => {
    expect(parseGithubCallbackQuery(`?code=${'x'.repeat(513)}`)).toBeNull();
    expect(parseGithubCallbackQuery('?state=one&state=two')).toBeNull();
    expect(parseGithubCallbackQuery('?iss=one&iss=two')).toBeNull();
  });

  it('compares the configured GitHub OAuth issuer including hosted base paths', () => {
    expect(expectedGithubIssuer('https://github.com')).toBe('https://github.com/login/oauth');
    expect(expectedGithubIssuer('https://github.com/')).toBe('https://github.com/login/oauth');
    expect(expectedGithubIssuer('https://git.example.test/tenant')).toBe(
      'https://git.example.test/tenant/login/oauth',
    );
    expect(githubIssuerMatches('https://github.com/login/oauth', 'https://github.com')).toBe(true);
    expect(
      githubIssuerMatches('https://github.com.evil.test/login/oauth', 'https://github.com'),
    ).toBe(false);
  });

  it('normalizes and caps repository data and serializes BigInt ids as strings', () => {
    const raw = {
      id: '9007199254740993',
      full_name: 'owner/project',
      name: 'project',
      description: 'd'.repeat(600),
      html_url: 'https://github.com/owner/project',
      language: 'TypeScript',
      stargazers_count: 9,
      forks_count: 2,
      topics: Array.from({ length: 25 }, (_, index) => `topic-${index}`),
      fork: false,
      archived: true,
      pushed_at: '2026-12-01T00:00:00Z',
    };
    const repo = normalizeGithubRepo(raw);
    expect(
      Boolean(
        repo &&
        repo.githubRepoId === 9007199254740993n &&
        repo.description?.length === 500 &&
        repo.topics.length === 20 &&
        repo.pushedAt instanceof Date,
      ),
    ).toBe(true);
    const item = toGithubRepoItem({
      ...repo,
      id: 'row-id',
      userId: 'user-id',
      connectionId: 'connection-id',
      selected: false,
      selectedAt: null,
      syncedAt: new Date(),
    } as never);
    expect(item.id).toBe('9007199254740993');
  });

  it('drops malformed repositories and unsafe links', () => {
    const raw = {
      id: 1,
      full_name: 'owner/project',
      name: 'project',
      description: null,
      html_url: 'http://github.com/owner/project',
      language: null,
      stargazers_count: 1,
      forks_count: 0,
      fork: false,
      archived: false,
    };
    expect(normalizeGithubRepo(raw)).toBeNull();
    expect(
      normalizeGithubRepo({
        ...raw,
        html_url: 'https://github.com/owner/project',
        forks_count: -1,
      }),
    ).toBeNull();
    expect(
      normalizeGithubRepo({ ...raw, html_url: 'https://github.com/owner/project', private: true }),
    ).toBeNull();
  });

  it('recognizes next-page links and validates unique digit-only selections', () => {
    expect(githubHasNextPage('<https://api.github.test/user/repos?page=2>; rel="next"')).toBe(true);
    expect(githubHasNextPage('<https://api.github.test/user/repos?page=1>; rel="last"')).toBe(
      false,
    );
    expect(normalizeSelectionIds(['11', '12'])).toEqual([11n, 12n]);
    expect(normalizeSelectionIds(['11', '011'])).toBeNull();
    expect(normalizeSelectionIds(['0'])).toBeNull();
    expect(normalizeSelectionIds(['12x'])).toBeNull();
  });
});
