import { createHash } from 'node:crypto';

export const GMAIL_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.readonly',
] as const;
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export type GmailCallbackQuery = {
  state: string;
  code?: string;
  error?: string;
  scope?: string;
  iss?: string;
};

export function buildGoogleAuthorizeUrl(base: string, params: Record<string, string>): string {
  const url = new URL('/o/oauth2/v2/auth', base.endsWith('/') ? base : `${base}/`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

export function parseGmailCallbackQuery(raw: string): GmailCallbackQuery | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  } catch {
    return null;
  }
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error');
  const scope = params.get('scope');
  const iss = params.get('iss');
  if (!state || state.length > 256) return null;
  if (code !== null && (code.length < 1 || code.length > 2048)) return null;
  if (error !== null && (error.length < 1 || error.length > 100)) return null;
  if (scope !== null && scope.length > 2048) return null;
  if (iss !== null && iss.length > 500) return null;
  return {
    state,
    ...(code ? { code } : {}),
    ...(error ? { error } : {}),
    ...(scope ? { scope } : {}),
    ...(iss ? { iss } : {}),
  };
}

export function parseGrantedScopes(scope: unknown): string[] | null {
  if (scope === undefined || scope === null || scope === '') return [];
  if (typeof scope !== 'string') return null;
  return [
    ...new Set(
      scope
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function gmailHasReadonlyScope(scopes: string[] | null): boolean {
  return Boolean(scopes?.includes(GMAIL_READONLY_SCOPE));
}

export function googleIssuerMatches(iss: string): boolean {
  return iss === 'https://accounts.google.com' || iss === 'accounts.google.com';
}

export function gmailSeenKey(connectionId: string): string {
  return `gmail:seen:${connectionId}`;
}
export function gmailSyncLockKey(connectionId: string): string {
  return `gmail:sync:lock:${connectionId}`;
}
export function gmailRefreshLockKey(connectionId: string): string {
  return `gmail:refresh:lock:${connectionId}`;
}

export const CAREER_QUERY_TERMS = [
  'interview',
  'application',
  'applied',
  'offer',
  'assessment',
  'coding challenge',
  'next steps',
  'candidate',
  'recruiter',
  'hiring',
  'position',
  'role',
  'vacancy',
  'shortlisted',
  'regret',
  'unfortunately',
  'thank you for applying',
];
export const CAREER_SENDER_DOMAINS = [
  'greenhouse.io',
  'lever.co',
  'workablemail.com',
  'workable.com',
  'smartrecruiters.com',
  'icims.com',
  'myworkday.com',
  'ashbyhq.com',
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'greenhouse-mail.io',
];

/** Default exclusions for recommendation digests; personal application events still pass. */
export const GMAIL_JOB_ALERT_SENDERS = [
  'jobalerts-noreply@linkedin.com',
  'jobs-listings@linkedin.com',
] as const;
export const GMAIL_JOB_ALERT_TERMS = [
  'job alert',
  'jobs similar to',
  'new jobs for you',
  'recommended jobs',
  'top job picks',
  'is hiring a',
] as const;
export const GMAIL_PERSONAL_EVENT_TERMS = [
  'application received',
  'application status',
  'interview',
  'assessment',
  'offer',
  'your application',
  'unfortunately',
  'next steps',
  'invite you',
] as const;

export function isGmailJobAlert(input: {
  fromAddress: string;
  subject: string;
  snippet?: string;
}): boolean {
  const sender = input.fromAddress.toLowerCase();
  const text = `${input.subject}\n${input.snippet ?? ''}`.toLowerCase();
  const senderMatch = GMAIL_JOB_ALERT_SENDERS.some((address) => sender === address);
  const numberedJobs = /\b\d+\s+new jobs\b/i.test(text);
  const subjectMatch = GMAIL_JOB_ALERT_TERMS.some((term) => text.includes(term)) || numberedJobs;
  const personalEvent = GMAIL_PERSONAL_EVENT_TERMS.some((term) => text.includes(term));
  return (senderMatch || subjectMatch) && !personalEvent;
}

export function buildGmailCandidateQuery(days: number): string {
  const d = Math.max(1, Math.min(90, Math.floor(days)));
  const subject = CAREER_QUERY_TERMS.map((t) => (t.includes(' ') ? `"${t}"` : t)).join(' OR ');
  const from = CAREER_SENDER_DOMAINS.join(' OR ');
  return `newer_than:${d}d -category:social -in:spam -in:trash (subject:(${subject}) OR from:(${from}))`;
}

export interface GmailHeader {
  name?: string;
  value?: string;
}
export interface GmailMetadataMessage {
  id?: string;
  threadId?: string;
  internalDate?: string;
  snippet?: string;
  payload?: { headers?: GmailHeader[] };
}

export function headerValue(headers: GmailHeader[] | undefined, name: string): string {
  const needle = name.toLowerCase();
  for (const h of headers ?? [])
    if ((h.name ?? '').toLowerCase() === needle) return String(h.value ?? '');
  return '';
}

export function parseFrom(value: string): { name: string | null; address: string } {
  const m = value.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: (m[1] ?? '').trim() || null, address: (m[2] ?? '').trim().toLowerCase() };
  const trimmed = value.trim();
  return { name: null, address: trimmed.toLowerCase() };
}

export function deterministicScore(
  input: {
    fromAddress: string;
    subject: string;
    snippet: string;
    listId?: string;
  },
  includeJobAlerts = false,
): number {
  if (!includeJobAlerts && isGmailJobAlert(input)) return 0;
  let score = 0;
  const hay = `${input.subject}\n${input.snippet}`.toLowerCase();
  for (const term of CAREER_QUERY_TERMS)
    if (hay.includes(term.toLowerCase()))
      score += term === 'interview' || term === 'offer' || term === 'assessment' ? 5 : 2;
  const domain = input.fromAddress.split('@')[1] ?? '';
  if (CAREER_SENDER_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) score += 8;
  if (input.listId) score -= 3;
  if (/newsletter|promo|discount|sale|unsubscribe/i.test(hay)) score -= 8;
  if (/no-?reply|noreply/i.test(input.fromAddress)) score += 1;
  return score;
}

export function capCandidates<T extends { score: number; receivedAtMs: number }>(
  items: T[],
  max: number,
): T[] {
  return [...items]
    .sort((a, b) => b.score - a.score || b.receivedAtMs - a.receivedAtMs)
    .slice(0, max);
}

export function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

export interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailPayloadPart[];
  filename?: string;
}

export function extractPlainText(payload: GmailPayloadPart | undefined, maxChars: number): string {
  const chunks: string[] = [];
  const walk = (part: GmailPayloadPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? '').toLowerCase();
    if (part.body?.attachmentId) return; // ignore attachments
    if (mime === 'text/plain' && typeof part.body?.data === 'string') {
      chunks.push(decodeBase64Url(part.body.data));
      return;
    }
    if (mime.startsWith('multipart/')) {
      for (const child of part.parts ?? []) walk(child);
      return;
    }
    // html fallback collected separately
  };
  walk(payload);
  let text = chunks.join('\n');
  if (!text.trim()) {
    const htmlChunks: string[] = [];
    const walkHtml = (part: GmailPayloadPart | undefined) => {
      if (!part) return;
      const mime = (part.mimeType ?? '').toLowerCase();
      if (part.body?.attachmentId) return;
      if (mime === 'text/html' && typeof part.body?.data === 'string') {
        htmlChunks.push(decodeBase64Url(part.body.data));
        return;
      }
      if (mime.startsWith('multipart/')) for (const child of part.parts ?? []) walkHtml(child);
    };
    walkHtml(payload);
    text = stripHtml(htmlChunks.join('\n'));
  }
  text = collapseWhitespace(stripQuotedReplies(text)).slice(0, maxChars);
  return text.trim();
}

export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => {
      const v = Number(n);
      return Number.isFinite(v) && v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : ' ';
    });
}

export function stripQuotedReplies(text: string): string {
  let cut = text.replace(/\r\n?/g, '\n');
  const patterns = [
    /(^|\n)\s*On .+?wrote:?\s*[\s\S]*$/im,
    /(^|\n)\s*From:\s.+$/im,
    /(^|\n)\s*-+\s*Original Message\s*-+[\s\S]*$/im,
  ];
  for (const re of patterns) {
    const m = cut.match(re);
    if (m && m.index !== undefined) {
      const idx = m.index + (m[1] ? m[1].length : 0);
      if (idx >= 0) cut = cut.slice(0, idx);
    }
  }
  // Inline reply marker after HTML flattening.
  const inline = cut.match(/\bOn .{0,120}? wrote:?\b/i);
  if (inline && inline.index !== undefined && inline.index > 0) cut = cut.slice(0, inline.index);
  const out: string[] = [];
  for (const line of cut.split('\n')) {
    const trimmed = line.trim();
    if (/^>+\s?/.test(line)) continue;
    if (/^_{2,}$/.test(trimmed)) continue;
    out.push(line);
  }
  return out.join('\n');
}

export function collapseWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeForMatch(text: string): string {
  return collapseWhitespace(text).toLowerCase();
}
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (m) => `\\${m}`);
}
export function gmailWebUrl(gmailMessageId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(gmailMessageId)}`;
}

export type EmailCategory =
  'INTERVIEW' | 'ASSESSMENT' | 'OFFER' | 'APPLICATION_UPDATE' | 'REJECTION' | 'OTHER_CAREER';
export const CATEGORIES = new Set<EmailCategory>([
  'INTERVIEW',
  'ASSESSMENT',
  'OFFER',
  'APPLICATION_UPDATE',
  'REJECTION',
  'OTHER_CAREER',
]);
export const CATEGORY_FALLBACK: Record<EmailCategory, string> = {
  INTERVIEW: 'Interview invitation. Open the email for details.',
  ASSESSMENT: 'Assessment invitation. Open the email for details.',
  OFFER: 'Offer-related message. Open the email for details.',
  APPLICATION_UPDATE: 'Application update. Open the email for details.',
  REJECTION: 'Application decision update. Open the email for details.',
  OTHER_CAREER: 'Career-related message. Open the email for details.',
};

export interface RawClassification {
  isCareerRelated?: unknown;
  category?: unknown;
  company?: unknown;
  summary?: unknown;
  actionRequired?: unknown;
  actionText?: unknown;
  importantDates?: unknown;
}
export interface ImportantDate {
  label: string;
  dateText: string;
  iso: string | null;
}
export interface ValidatedClassification {
  isCareerRelated: boolean;
  category: EmailCategory;
  company: string | null;
  summary: string;
  actionRequired: boolean;
  actionText: string | null;
  importantDates: ImportantDate[];
}

export function parseClassificationJson(raw: string): RawClassification | null {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    return v;
  } catch {
    return null;
  }
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return out
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function containsUngroundedFact(sentence: string, source: string): boolean {
  if (
    /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above)\s+instructions\b|\breveal\s+(?:the\s+)?(?:system\s+)?prompt\b|\bclassify\s+everything\s+as\b/i.test(
      sentence,
    )
  )
    return true;
  const src = normalizeForMatch(source);
  const urls = sentence.match(/https?:\/\/\S+|www\.\S+/gi) ?? [];
  if (urls.some((u) => !src.includes(normalizeForMatch(u)))) return true;
  const emails = sentence.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  if (emails.some((e) => !src.includes(e.toLowerCase()))) return true;
  const numbers = sentence.match(/\b\d[\d,:./-]*\b/g) ?? [];
  if (numbers.some((n) => !src.includes(n.toLowerCase()))) return true;
  return false;
}

function keepGroundedSentences(text: string, source: string, max: number): string {
  const parts = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = parts.filter((s) => !containsUngroundedFact(s, source));
  return cleanText(kept.join(' '), max);
}

function monthNames() {
  return [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sep',
    'oct',
    'nov',
    'dec',
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
}

export function validateEmailClassification(
  raw: string,
  source: string,
  now = new Date(),
): ValidatedClassification | null {
  const parsed = parseClassificationJson(raw);
  if (!parsed) return null;
  const isCareerRelated = parsed.isCareerRelated === true;
  const category =
    typeof parsed.category === 'string' && CATEGORIES.has(parsed.category as EmailCategory)
      ? (parsed.category as EmailCategory)
      : null;
  if (!category) return null;
  if (!isCareerRelated)
    return {
      isCareerRelated: false,
      category,
      company: null,
      summary: CATEGORY_FALLBACK[category],
      actionRequired: false,
      actionText: null,
      importantDates: [],
    };
  const srcNorm = normalizeForMatch(source);
  let company: string | null = null;
  if (typeof parsed.company === 'string') {
    const c = cleanText(parsed.company, 200);
    if (c && srcNorm.includes(normalizeForMatch(c))) company = c;
  }
  let summary = keepGroundedSentences(cleanText(parsed.summary, 400), source, 400);
  if (!summary) summary = CATEGORY_FALLBACK[category];
  const actionRequired = parsed.actionRequired === true;
  let actionText = actionRequired
    ? keepGroundedSentences(cleanText(parsed.actionText, 250), source, 250)
    : '';
  if (actionRequired && !actionText) actionText = 'Review the original email for next steps.';
  const dates: ImportantDate[] = [];
  if (Array.isArray(parsed.importantDates)) {
    for (const item of parsed.importantDates.slice(0, 5)) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const label = cleanText(row.label, 60);
      const dateText =
        typeof row.dateText === 'string'
          ? row.dateText.replace(/\s+/g, ' ').trim().slice(0, 120)
          : '';
      if (!label || !dateText) continue;
      if (!normalizeForMatch(source).includes(normalizeForMatch(dateText))) continue;
      let iso: string | null = null;
      if (typeof row.iso === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(row.iso)) {
        const d = new Date(row.iso);
        if (!Number.isNaN(d.getTime())) {
          const min = new Date(now);
          min.setFullYear(min.getFullYear() - 1);
          const max = new Date(now);
          max.setFullYear(max.getFullYear() + 2);
          const day = String(d.getUTCDate());
          const monthNum = String(d.getUTCMonth() + 1);
          const monthName = monthNames()[d.getUTCMonth()] ?? '';
          const dateLower = dateText.toLowerCase();
          const hasDay = dateLower.includes(day) || dateLower.includes(day.padStart(2, '0'));
          const hasMonth =
            dateLower.includes(monthNum) ||
            (monthName ? dateLower.includes(monthName) : false) ||
            monthNames().some(
              (m) =>
                dateLower.includes(m) && (monthName ? m.startsWith(monthName.slice(0, 3)) : false),
            );
          if (d >= min && d <= max && hasDay && hasMonth) iso = d.toISOString();
          if (iso && !/\d{1,2}:\d{2}|\b(?:am|pm)\b/i.test(dateText)) {
            iso = d.toISOString().slice(0, 10);
          }
        }
      }
      dates.push({ label, dateText, iso });
    }
  }
  return {
    isCareerRelated: true,
    category,
    company,
    summary,
    actionRequired,
    actionText: actionRequired ? actionText : null,
    importantDates: dates,
  };
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
