import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import type { JobSource, NormalizedJob, SearchParams } from './job.types';
import { normalizeAdzuna, normalizeArbeitnow, normalizeRemoteOk } from './job-normalization';

export type ProviderFailure = 'TIMEOUT' | 'RATE_LIMITED' | 'UNAVAILABLE';
export class JobProviderError extends Error {
  constructor(readonly code: ProviderFailure) {
    super(code);
    this.name = 'JobProviderError';
  }
}
export interface ProviderResult {
  jobs: NormalizedJob[];
  status: 'OK' | 'NOT_CONFIGURED';
}
export interface JobProvider {
  readonly source: JobSource;
  search(params: SearchParams): Promise<ProviderResult>;
}
const ADZUNA_DOMAINS: Record<string, string> = {
  gb: 'co.uk',
  us: 'com',
  at: 'at',
  au: 'com.au',
  be: 'be',
  br: 'com.br',
  ca: 'ca',
  ch: 'ch',
  de: 'de',
  es: 'es',
  fr: 'fr',
  in: 'in',
  it: 'it',
  mx: 'com.mx',
  nl: 'nl',
  nz: 'co.nz',
  pl: 'pl',
  sg: 'com.sg',
  za: 'co.za',
};
const MAX_BYTES = 3 * 1024 * 1024;
let remotePending: Promise<unknown> | null = null;
let remoteFeed: { loadedAt: number; jobs: NormalizedJob[] } | null = null;
export class RemoteOkThrottle {
  private nextAt = 0;
  private pending: Promise<unknown> | null = null;
  constructor(
    private readonly now: () => number = Date.now,
    private readonly pause: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}
  reset(): void {
    this.nextAt = 0;
    this.pending = null;
  }
  run<T>(fetchFeed: () => Promise<T>): Promise<T> {
    if (!this.pending)
      this.pending = (async () => {
        const wait = Math.max(0, this.nextAt - this.now());
        if (wait) await this.pause(wait);
        this.nextAt = this.now() + 1500;
        return fetchFeed();
      })().finally(() => {
        this.pending = null;
      });
    return this.pending as Promise<T>;
  }
}
const remoteOkThrottle = new RemoteOkThrottle();

function isTimeoutFailure(error: unknown): boolean {
  let current: unknown = error;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 5 && current && !visited.has(current); depth += 1) {
    visited.add(current);
    if (typeof current === 'object') {
      const failure = current as { name?: unknown; code?: unknown; cause?: unknown };
      if (
        ['TimeoutError', 'AbortError'].includes(String(failure.name)) ||
        [
          'ABORT_ERR',
          'UND_ERR_HEADERS_TIMEOUT',
          'UND_ERR_BODY_TIMEOUT',
          'UND_ERR_CONNECT_TIMEOUT',
          'ETIMEDOUT',
        ].includes(String(failure.code))
      )
        return true;
      current = failure.cause;
    } else {
      break;
    }
  }
  return false;
}

function mapRequestFailure(error: unknown): JobProviderError {
  if (error instanceof JobProviderError) return error;
  return new JobProviderError(isTimeoutFailure(error) ? 'TIMEOUT' : 'UNAVAILABLE');
}

async function readLimited(response: Response): Promise<string> {
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!type.includes('application/json')) throw new JobProviderError('UNAVAILABLE');
  if (!response.body) throw new JobProviderError('UNAVAILABLE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new JobProviderError('UNAVAILABLE');
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function requestJson(url: URL, timeout: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'CareerAgent/1.0' },
    });
  } catch (e) {
    throw mapRequestFailure(e);
  }
  if (response.status === 429) throw new JobProviderError('RATE_LIMITED');
  if (!response.ok) throw new JobProviderError('UNAVAILABLE');
  try {
    return JSON.parse(await readLimited(response)) as unknown;
  } catch (e) {
    throw mapRequestFailure(e);
  }
}
function normalizeText(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase();
}
function includesTerm(haystack: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}($|[^\\p{L}\\p{N}_])`, 'iu').test(haystack);
}
export function filterProviderJobs(jobs: NormalizedJob[], params: SearchParams): NormalizedJob[] {
  const q = normalizeText(params.q).trim().split(/\s+/).filter(Boolean);
  const profileTerms = (params.profileKeywords ?? []).map(normalizeText).filter(Boolean);
  const location = normalizeText(params.location.trim());
  return jobs.filter((job) => {
    const haystack = normalizeText(`${job.title} ${job.tags.join(' ')} ${job.description}`);
    return (
      (params.queryMode === 'PROFILE'
        ? profileTerms.some((term) => includesTerm(haystack, term))
        : q.every((word) => haystack.includes(word))) &&
      (!location || normalizeText(job.location).includes(location)) &&
      (!params.remoteOnly || job.remote === true)
    );
  });
}
class AdzunaProvider implements JobProvider {
  readonly source = 'ADZUNA' as const;
  constructor(private readonly config: AppConfigService) {}
  async search(params: SearchParams): Promise<ProviderResult> {
    if (!this.config.adzunaAppId || !this.config.adzunaAppKey)
      return { jobs: [], status: 'NOT_CONFIGURED' };
    const base = new URL(
      this.config.adzunaBaseUrl.endsWith('/')
        ? this.config.adzunaBaseUrl
        : `${this.config.adzunaBaseUrl}/`,
    );
    const url = new URL(`jobs/${params.country}/search/1`, base);
    url.searchParams.set('app_id', this.config.adzunaAppId);
    url.searchParams.set('app_key', this.config.adzunaAppKey);
    url.searchParams.set('results_per_page', '20');
    if (params.queryMode === 'PROFILE') {
      if (params.profileHeadline) url.searchParams.set('what', params.profileHeadline);
      if (params.profileSkills?.length)
        url.searchParams.set('what_or', params.profileSkills.join(' '));
    } else if (params.q) url.searchParams.set('what', params.q);
    if (params.location) url.searchParams.set('where', params.location);
    if (params.salaryMin !== undefined)
      url.searchParams.set('salary_min', String(params.salaryMin));
    const jobs = normalizeAdzuna(await requestJson(url, this.config.jobsProviderTimeoutMs));
    const localAttribution = `https://www.adzuna.${ADZUNA_DOMAINS[params.country] ?? 'com'}/`;
    return {
      jobs: filterProviderJobs(jobs, params)
        .slice(0, 20)
        .map((job) => ({ ...job, attributionUrl: localAttribution })),
      status: 'OK',
    };
  }
}

class ArbeitnowProvider implements JobProvider {
  readonly source = 'ARBEITNOW' as const;
  constructor(private readonly config: AppConfigService) {}
  async search(params: SearchParams): Promise<ProviderResult> {
    const url = new URL(this.config.arbeitnowBaseUrl);
    url.searchParams.set('page', '1');
    const jobs = normalizeArbeitnow(await requestJson(url, this.config.jobsProviderTimeoutMs));
    return { jobs: filterProviderJobs(jobs, params).slice(0, 20), status: 'OK' };
  }
}

class RemoteOkProvider implements JobProvider {
  readonly source = 'REMOTEOK' as const;
  constructor(private readonly config: AppConfigService) {}
  async search(params: SearchParams): Promise<ProviderResult> {
    const jobs = await this.remoteOkFeed();
    return { jobs: filterProviderJobs(jobs, params).slice(0, 20), status: 'OK' };
  }
  private async remoteOkFeed(): Promise<NormalizedJob[]> {
    const now = Date.now();
    if (remoteFeed && now - remoteFeed.loadedAt < this.config.jobsCacheTtlSeconds * 1000)
      return remoteFeed.jobs;
    if (!remotePending) {
      remotePending = remoteOkThrottle
        .run(async () => {
          const payload = await requestJson(
            new URL(this.config.remoteokBaseUrl),
            this.config.jobsProviderTimeoutMs,
          );
          const jobs = normalizeRemoteOk(payload);
          remoteFeed = { loadedAt: Date.now(), jobs };
          return jobs;
        })
        .finally(() => {
          remotePending = null;
        });
    }
    return remotePending as Promise<NormalizedJob[]>;
  }
}

@Injectable()
export class JobProviders {
  private readonly providers: Map<JobSource, JobProvider>;
  constructor(config: AppConfigService) {
    const adapters: JobProvider[] = [
      new AdzunaProvider(config),
      new ArbeitnowProvider(config),
      new RemoteOkProvider(config),
    ];
    this.providers = new Map(adapters.map((provider) => [provider.source, provider]));
  }
  static resetRemoteOkStateForTests(): void {
    remotePending = null;
    remoteFeed = null;
    remoteOkThrottle.reset();
  }
  search(source: JobSource, params: SearchParams): Promise<ProviderResult> {
    const provider = this.providers.get(source);
    if (!provider) throw new JobProviderError('UNAVAILABLE');
    return provider.search(params);
  }
}
