import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { JobsService } from './jobs.service';
import type { NormalizedJob } from './job.types';

const job: NormalizedJob = {
  source: 'ARBEITNOW',
  externalId: 'job-1',
  title: 'Engineer',
  company: 'Company',
  location: 'Berlin',
  remote: false,
  url: 'https://example.test/job',
  description: 'TypeScript',
  tags: ['TypeScript'],
  salaryMin: null,
  salaryMax: null,
  salaryEstimated: false,
  salaryCurrency: null,
  employmentType: null,
  postedAt: null,
  sourceName: 'Arbeitnow',
  attributionUrl: 'https://www.arbeitnow.com/',
};
function setup() {
  const store = new Map<string, string>();
  let calls = 0;
  let fail = false;
  let configured = true;
  const redis = {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    setWithTtl: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
  };
  const prisma = {
    profile: {
      findUnique: () =>
        Promise.resolve({
          headline: 'Engineer',
          location: 'Berlin',
          background: 'PROFESSIONAL',
        }),
    },
    profileSkill: { findMany: () => Promise.resolve([{ name: 'TypeScript' }]) },
    userJob: { findMany: () => Promise.resolve([]) },
  };
  const providers = {
    search: () => {
      calls += 1;
      if (fail) return Promise.reject(new Error('private provider text'));
      if (!configured) return Promise.resolve({ jobs: [], status: 'NOT_CONFIGURED' as const });
      return Promise.resolve({ jobs: [job], status: 'OK' });
    },
  };
  const config = { jobsRequestsPerMinute: 20, jobsCacheTtlSeconds: 900 };
  const logger = { warn: jest.fn() };
  const service = new JobsService(
    prisma as never,
    redis as never,
    providers as never,
    config as never,
    new FixedWindowLimiter(),
    logger as never,
  );
  return {
    service,
    store,
    get calls() {
      return calls;
    },
    setFail(value: boolean) {
      fail = value;
    },
    setConfigured(value: boolean) {
      configured = value;
    },
    logger,
  };
}
const query = {
  q: 'Engineer',
  location: '',
  remoteOnly: false,
  sources: ['ARBEITNOW'] as ['ARBEITNOW'],
  country: 'gb',
  sort: 'match' as const,
};
describe('JobsService cache and fallback', () => {
  it('caches provider results and reuses a cache hit', async () => {
    const ctx = setup();
    const first = await ctx.service.search('user', query);
    const second = await ctx.service.search('user', query);
    expect(first.jobs).toHaveLength(1);
    expect(second.jobs).toEqual(first.jobs);
    expect(ctx.calls).toBe(1);
  });
  it('returns stale cached results after provider failure with a content-free warning', async () => {
    const ctx = setup();
    await ctx.service.search('user', query);
    for (const key of ctx.store.keys()) if (!key.endsWith(':stale')) ctx.store.delete(key);
    ctx.setFail(true);
    const result = await ctx.service.search('user', query);
    expect(result.sources[0]).toMatchObject({ status: 'UNAVAILABLE', stale: true });
    expect(result.jobs).toHaveLength(1);
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      { providerName: 'Arbeitnow', errorCode: 'UNAVAILABLE' },
      'Job provider request failed',
    );
    expect(JSON.stringify(ctx.logger.warn.mock.calls)).not.toContain('private provider text');
  });
  it('reports an unconfigured provider without preventing a valid search response', async () => {
    const ctx = setup();
    ctx.setConfigured(false);
    const result = await ctx.service.search('user', query);
    expect(result.sources[0]).toMatchObject({ status: 'NOT_CONFIGURED', count: 0 });
    expect(result.jobs).toEqual([]);
  });
});
