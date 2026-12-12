import type { JobSource, NormalizedJob } from './job.types';

const SOURCE_NAMES: Record<JobSource, string> = {
  ADZUNA: 'Adzuna',
  ARBEITNOW: 'Arbeitnow',
  REMOTEOK: 'Remote OK',
};
const ATTRIBUTION: Record<JobSource, string> = {
  ADZUNA: 'https://www.adzuna.com/',
  ARBEITNOW: 'https://www.arbeitnow.com/',
  REMOTEOK: 'https://remoteok.com/',
};

export function plainText(input: unknown): string {
  if (typeof input !== 'string') return '';
  const decoded = input
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[\da-f]+|\d+);?/gi, (_, value: string) => {
      const n =
        value[0]?.toLowerCase() === 'x' ? parseInt(value.slice(1), 16) : parseInt(value, 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
  return [...decoded]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code <= 31 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000);
}
function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? plainText(value).slice(0, max).trim() : '';
}
function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}
function dateIso(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed =
    typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
function tags(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((x): x is string => typeof x === 'string')
        .map((x) => clean(x, 100))
        .filter(Boolean)
        .slice(0, 40)
    : [];
}
export function normalizeJob(
  source: JobSource,
  raw: Record<string, unknown>,
): NormalizedJob | null {
  const title = clean(source === 'REMOTEOK' ? raw.position : raw.title, 300);
  const company = clean(
    source === 'ADZUNA'
      ? (raw.company as Record<string, unknown> | undefined)?.display_name
      : source === 'ARBEITNOW'
        ? raw.company_name
        : raw.company,
    200,
  );
  const location = clean(
    source === 'ADZUNA'
      ? (raw.location as Record<string, unknown> | undefined)?.display_name
      : raw.location,
    300,
  );
  const url = httpUrl(source === 'ADZUNA' ? raw.redirect_url : raw.url);
  const external = raw.id ?? raw.slug;
  if (
    !title ||
    !url ||
    (typeof external !== 'string' && typeof external !== 'number') ||
    !String(external).trim()
  )
    return null;
  const remote = source === 'REMOTEOK' ? true : typeof raw.remote === 'boolean' ? raw.remote : null;
  const tagList = tags(raw.tags);
  const types = tags(raw.job_types);
  const contract =
    typeof raw.contract_type === 'string'
      ? raw.contract_type
      : typeof raw.contract_time === 'string'
        ? raw.contract_time
        : (types[0] ?? null);
  return {
    source,
    externalId: String(external).slice(0, 200),
    title,
    company,
    location,
    remote,
    url,
    description: clean(raw.description, 5000),
    tags: [...new Set([...tagList, ...types])],
    salaryMin: finite(raw.salary_min),
    salaryMax: finite(raw.salary_max),
    salaryEstimated:
      source === 'ADZUNA' && (raw.salary_is_predicted === 1 || raw.salary_is_predicted === '1'),
    salaryCurrency: null,
    employmentType: contract,
    postedAt: dateIso(
      source === 'ADZUNA' ? raw.created : source === 'ARBEITNOW' ? raw.created_at : raw.date,
    ),
    sourceName: SOURCE_NAMES[source],
    attributionUrl: ATTRIBUTION[source],
  };
}
export function normalizeAdzuna(payload: unknown): NormalizedJob[] {
  const results = (payload as { results?: unknown })?.results;
  return Array.isArray(results)
    ? results
        .map((x) => normalizeJob('ADZUNA', x as Record<string, unknown>))
        .filter((x): x is NormalizedJob => x !== null)
    : [];
}
export function normalizeArbeitnow(payload: unknown): NormalizedJob[] {
  const results = (payload as { data?: unknown })?.data;
  return Array.isArray(results)
    ? results
        .map((x) => normalizeJob('ARBEITNOW', x as Record<string, unknown>))
        .filter((x): x is NormalizedJob => x !== null)
    : [];
}
export function normalizeRemoteOk(payload: unknown): NormalizedJob[] {
  if (!Array.isArray(payload)) return [];
  return payload
    .slice(1)
    .map((x) => normalizeJob('REMOTEOK', x as Record<string, unknown>))
    .filter((x): x is NormalizedJob => x !== null);
}
