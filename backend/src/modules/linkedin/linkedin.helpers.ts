import { createHash } from 'node:crypto';

export const LINKEDIN_SCOPES = ['openid', 'profile', 'w_member_social'] as const;
export const LITTLE_RESERVED = [
  '"',
  '|',
  '{',
  '}',
  '@',
  '[',
  ']',
  '(',
  ')',
  '<',
  '>',
  '#',
  '\\',
  '*',
  '_',
  '~',
] as const;
export type LinkedInCallbackQuery = { state: string; code?: string; error?: string; iss?: string };

export function normalizePostContent(value: unknown): string {
  if (typeof value !== 'string') throw new Error('INVALID_CONTENT');
  const content = value
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (
    [...content].some((character) => {
      const code = character.codePointAt(0)!;
      return (
        code === 0 ||
        (code >= 1 && code <= 8) ||
        code === 11 ||
        code === 12 ||
        (code >= 14 && code <= 31) ||
        (code >= 127 && code <= 159)
      );
    })
  )
    throw new Error('INVALID_CONTENT');
  if (content.length < 1 || content.length > 3000) throw new Error('INVALID_CONTENT');
  return content;
}

export function postContentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function toLinkedInCommentary(content: string): string {
  const reserved = new Set<string>(LITTLE_RESERVED);
  const escapeText = (text: string) =>
    [...text].map((character) => (reserved.has(character) ? `\\${character}` : character)).join('');
  const urls = [...content.matchAll(/https?:\/\/[^\s]+/gi)].map((match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  const hashtagPattern = /(?<![A-Za-z0-9])#([A-Za-z0-9_]{1,50})/g;
  let commentary = '';
  let cursor = 0;
  for (const match of content.matchAll(hashtagPattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (urls.some((url) => start >= url.start && start < url.end)) continue;
    commentary += escapeText(content.slice(cursor, start));
    commentary += `{hashtag|\\#|${escapeText(match[1] ?? '')}}`;
    cursor = end;
  }
  return commentary + escapeText(content.slice(cursor));
}

export function fromLinkedInCommentary(commentary: string): string {
  const reserved = new Set<string>(LITTLE_RESERVED);
  const unescape = (value: string) => {
    let text = '';
    for (let index = 0; index < value.length; index += 1) {
      const current = value[index];
      const next = value[index + 1];
      if (current === '\\' && next && reserved.has(next)) {
        text += next;
        index += 1;
      } else text += current;
    }
    return text;
  };
  const template = /\{hashtag\|\\#\|((?:\\.|[^}])*)\}/g;
  let decoded = '';
  let cursor = 0;
  for (const match of commentary.matchAll(template)) {
    const start = match.index ?? 0;
    decoded += unescape(commentary.slice(cursor, start));
    decoded += `#${unescape(match[1] ?? '')}`;
    cursor = start + match[0].length;
  }
  decoded += unescape(commentary.slice(cursor));
  return decoded;
}

export function buildPostUrl(urn: string | null): string | null {
  if (!urn || !/^urn:li:(?:share|ugcPost):[A-Za-z0-9_-]+$/.test(urn)) return null;
  return `https://www.linkedin.com/feed/update/${urn}/`;
}

export function buildLinkedinAuthorizeUrl(
  base: string,
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  const url = new URL('/oauth/v2/authorization', base);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('scope', LINKEDIN_SCOPES.join(' '));
  return url.toString();
}

export function parseLinkedinCallbackQuery(raw: string): LinkedInCallbackQuery | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  } catch {
    return null;
  }
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error');
  const iss = params.get('iss');
  if (
    !state ||
    state.length > 256 ||
    (code !== null && code.length > 2048) ||
    (error !== null && error.length > 100) ||
    (iss !== null && iss.length > 500)
  )
    return null;
  return { state, ...(code ? { code } : {}), ...(error ? { error } : {}), ...(iss ? { iss } : {}) };
}

export function linkedinIssuerMatches(issuer: string): boolean {
  return issuer === 'https://www.linkedin.com';
}
export function parseLinkedinScopes(scope: unknown): string[] | null {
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
export function linkedinHasPublishScope(scopes: string[] | null): boolean {
  return Boolean(scopes?.includes('w_member_social'));
}
export function linkedinScopesAreAllowed(scopes: string[] | null): boolean {
  return Boolean(
    scopes &&
    linkedinHasPublishScope(scopes) &&
    scopes.every((scope) => LINKEDIN_SCOPES.includes(scope as (typeof LINKEDIN_SCOPES)[number])),
  );
}
export function providerErrorCode(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const code = (payload as Record<string, unknown>).code;
  return typeof code === 'string' && /^[A-Z_]{3,40}$/.test(code) ? code : null;
}

export const LINKEDIN_TRANSITIONS = {
  DRAFT: ['DRAFT', 'APPROVED'],
  APPROVED: ['DRAFT', 'PUBLISHING'],
  PUBLISHING: ['PUBLISHED', 'FAILED'],
  PUBLISHED: [],
  FAILED: ['DRAFT', 'APPROVED'],
} as const;
