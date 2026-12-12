import type { GithubRepo } from '../../generated/prisma/client';
import type { GithubRepoItem } from './github.types';

export interface NormalizedGithubRepo {
  githubRepoId: bigint;
  fullName: string;
  name: string;
  description: string | null;
  htmlUrl: string;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  isFork: boolean;
  isArchived: boolean;
  pushedAt: Date | null;
}

export function buildGithubAuthorizeUrl(
  baseUrl: string,
  clientId: string,
  redirectUri: string,
  state: string,
  codeChallenge: string,
): string {
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  const url = new URL('login/oauth/authorize', base);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function parseGithubScopes(scope: unknown): string[] | null {
  if (scope === undefined || scope === null || scope === '') return [];
  if (typeof scope !== 'string') return null;
  return [
    ...new Set(
      scope
        .split(/[\s,]+/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

export function scopesAreAllowed(scopes: string[]): boolean {
  return scopes.every((scope) => scope === 'read:user');
}

export function httpsUrl(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' || value.length > maxLength) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function optionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  return value.trim().slice(0, maxLength) || null;
}

export function normalizeGithubRepo(value: unknown): NormalizedGithubRepo | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.private === true || raw.visibility === 'private') return null;
  const rawId = raw.id;
  if (
    (typeof rawId !== 'number' && typeof rawId !== 'string') ||
    (typeof rawId === 'number' && (!Number.isSafeInteger(rawId) || rawId <= 0)) ||
    (typeof rawId === 'string' && !/^\d{1,20}$/.test(rawId))
  )
    return null;
  let githubRepoId: bigint;
  try {
    githubRepoId = BigInt(rawId);
  } catch {
    return null;
  }
  if (githubRepoId <= 0n) return null;
  const fullName = optionalText(raw.full_name, 200);
  const name = optionalText(raw.name, 100);
  const htmlUrl = httpsUrl(raw.html_url, 500);
  const description = optionalText(raw.description, 500);
  const language = optionalText(raw.language, 60);
  const stars = raw.stargazers_count;
  const forks = raw.forks_count;
  if (
    !fullName ||
    !name ||
    !htmlUrl ||
    description === undefined ||
    language === undefined ||
    typeof stars !== 'number' ||
    !Number.isSafeInteger(stars) ||
    stars < 0 ||
    typeof forks !== 'number' ||
    !Number.isSafeInteger(forks) ||
    forks < 0 ||
    typeof raw.fork !== 'boolean' ||
    typeof raw.archived !== 'boolean' ||
    (raw.topics !== undefined && !Array.isArray(raw.topics))
  )
    return null;
  const topics = (Array.isArray(raw.topics) ? raw.topics : [])
    .filter((topic): topic is string => typeof topic === 'string')
    .map((topic) => topic.trim().slice(0, 50))
    .filter(Boolean)
    .slice(0, 20);
  let pushedAt: Date | null = null;
  if (typeof raw.pushed_at === 'string') {
    const parsed = new Date(raw.pushed_at);
    if (!Number.isNaN(parsed.getTime())) pushedAt = parsed;
  }
  return {
    githubRepoId,
    fullName,
    name,
    description,
    htmlUrl,
    language,
    stars,
    forks,
    topics,
    isFork: raw.fork,
    isArchived: raw.archived,
    pushedAt,
  };
}

export function toGithubRepoItem(repo: GithubRepo): GithubRepoItem {
  return {
    id: repo.githubRepoId.toString(),
    fullName: repo.fullName,
    name: repo.name,
    description: repo.description,
    htmlUrl: repo.htmlUrl,
    language: repo.language,
    stars: repo.stars,
    forks: repo.forks,
    topics: repo.topics,
    isFork: repo.isFork,
    isArchived: repo.isArchived,
    pushedAt: repo.pushedAt?.toISOString() ?? null,
    selected: repo.selected,
  };
}

export function githubHasNextPage(linkHeader: string | null): boolean {
  return typeof linkHeader === 'string' && /rel\s*=\s*"?next"?/i.test(linkHeader);
}

export interface GithubCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
  iss?: string;
}

const GITHUB_CALLBACK_PARAMETERS = new Set([
  'code',
  'state',
  'error',
  'error_description',
  'error_uri',
  'iss',
]);

export function parseGithubCallbackQuery(search: string): GithubCallbackQuery | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const result: GithubCallbackQuery = {};
  for (const [key, value] of params) {
    if (!GITHUB_CALLBACK_PARAMETERS.has(key)) continue;
    if (value.length > 512 || Object.hasOwn(result, key)) return null;
    result[key as keyof GithubCallbackQuery] = value;
  }
  return result;
}

export function expectedGithubIssuer(baseUrl: string): string {
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  const issuer = new URL('login/oauth', base).toString();
  return issuer.endsWith('/') ? issuer.slice(0, -1) : issuer;
}

export function githubIssuerMatches(issuer: string, baseUrl: string): boolean {
  return issuer === expectedGithubIssuer(baseUrl);
}

export function normalizeSelectionIds(repoIds: string[]): bigint[] | null {
  const normalized: bigint[] = [];
  const seen = new Set<string>();
  for (const value of repoIds) {
    if (!/^\d{1,20}$/.test(value)) return null;
    const canonical = BigInt(value).toString();
    if (canonical === '0' || seen.has(canonical)) return null;
    seen.add(canonical);
    normalized.push(BigInt(canonical));
  }
  return normalized;
}
