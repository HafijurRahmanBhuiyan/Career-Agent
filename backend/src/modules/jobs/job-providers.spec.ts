import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { AppConfigService } from '../../config/app-config.service';
import { filterProviderJobs, JobProviders, RemoteOkThrottle } from './job-providers';
import { normalizeJob } from './job-normalization';
import type { SearchParams } from './job.types';

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as { port: number }).port;
}
async function close(server: Server): Promise<void> {
  server.close();
  server.closeAllConnections();
  await once(server, 'close');
}
const config = (values: Record<string, unknown>) =>
  ({
    adzunaAppId: undefined,
    adzunaAppKey: undefined,
    adzunaBaseUrl: '',
    arbeitnowBaseUrl: '',
    remoteokBaseUrl: '',
    jobsProviderTimeoutMs: 1000,
    jobsCacheTtlSeconds: 900,
    ...values,
  }) as AppConfigService;
const sendJson = (res: import('node:http').ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
describe('job provider HTTP adapters', () => {
  it('keeps explicit all-word matching while profile discovery uses any profile term', () => {
    const job = normalizeJob('ARBEITNOW', {
      id: 'profile-job',
      title: 'React Developer',
      url: 'https://jobs.example/profile',
      tags: [],
      description: 'Build user interfaces',
    });
    if (!job) throw new Error('Expected normalized test job');
    const base: SearchParams = {
      q: 'engineer react',
      location: '',
      remoteOnly: false,
      sources: ['ARBEITNOW'],
      country: 'gb',
      sort: 'match' as const,
    };
    expect(filterProviderJobs([job], { ...base, queryMode: 'EXPLICIT' })).toHaveLength(0);
    expect(
      filterProviderJobs([job], {
        ...base,
        q: '',
        queryMode: 'PROFILE',
        profileKeywords: ['engineer', 'React', 'TypeScript'],
      }),
    ).toHaveLength(1);
  });
  it('sends Adzuna credentials and normalized search parameters to its configured base', async () => {
    const received = {
      path: '',
      resultsPerPage: '',
      keyPresent: false,
      what: '',
      whatOr: '',
      userAgent: '',
    };
    const server = createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://localhost');
      received.path = parsed.pathname;
      received.resultsPerPage = parsed.searchParams.get('results_per_page') ?? '';
      received.keyPresent = parsed.searchParams.get('app_key') === 'app-key';
      received.what = parsed.searchParams.get('what') ?? '';
      received.whatOr = parsed.searchParams.get('what_or') ?? '';
      received.userAgent = req.headers['user-agent'] ?? '';
      sendJson(res, {
        results: [
          {
            id: 1,
            title: 'Engineer',
            company: { display_name: 'A' },
            location: { display_name: 'London' },
            description: 'React engineer',
            redirect_url: 'https://jobs.example/1',
          },
        ],
      });
    });
    const port = await listen(server);
    try {
      const provider = new JobProviders(
        config({
          adzunaAppId: 'app-id',
          adzunaAppKey: 'app-key',
          adzunaBaseUrl: `http://127.0.0.1:${port}/v1/api`,
        }),
      );
      const result = await provider.search('ADZUNA', {
        q: 'react',
        location: 'London',
        remoteOnly: false,
        sources: ['ADZUNA'],
        country: 'gb',
        sort: 'match',
      });
      expect(result.jobs).toHaveLength(1);
      expect(received.path).toBe('/v1/api/jobs/gb/search/1');
      expect(received.resultsPerPage).toBe('20');
      expect(received.keyPresent).toBe(true);
      expect(received.userAgent).toBe('CareerAgent/1.0');
      const profileResult = await provider.search('ADZUNA', {
        q: '',
        queryMode: 'PROFILE',
        profileHeadline: 'engineer',
        profileSkills: ['React', 'TypeScript'],
        profileKeywords: ['engineer', 'React', 'TypeScript'],
        location: '',
        remoteOnly: false,
        sources: ['ADZUNA'],
        country: 'gb',
        sort: 'match',
      });
      expect(profileResult.jobs).toHaveLength(1);
      expect(received.what).toBe('engineer');
      expect(received.whatOr).toBe('React TypeScript');
    } finally {
      await close(server);
    }
  });
  it('reports missing Adzuna credentials without a provider request', async () => {
    const result = await new JobProviders(config({})).search('ADZUNA', {
      q: '',
      location: '',
      remoteOnly: false,
      sources: ['ADZUNA'],
      country: 'gb',
      sort: 'match',
    });
    expect(result).toEqual({ jobs: [], status: 'NOT_CONFIGURED' });
  });
  it('maps HTTP 429 to RATE_LIMITED', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end('{"secret":"must-not-escape"}');
    });
    const port = await listen(server);
    try {
      const provider = new JobProviders(
        config({ arbeitnowBaseUrl: `http://127.0.0.1:${port}/api` }),
      );
      await expect(
        provider.search('ARBEITNOW', {
          q: '',
          location: '',
          remoteOnly: false,
          sources: ['ARBEITNOW'],
          country: 'gb',
          sort: 'match',
        }),
      ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    } finally {
      await close(server);
    }
  });
  it('maps an HTTP 500 and invalid JSON to UNAVAILABLE', async () => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/failure') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{}');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{invalid');
      }
    });
    const port = await listen(server);
    try {
      for (const path of ['/failure', '/invalid']) {
        const provider = new JobProviders(
          config({ arbeitnowBaseUrl: `http://127.0.0.1:${port}${path}` }),
        );
        await expect(
          provider.search('ARBEITNOW', {
            q: '',
            location: '',
            remoteOnly: false,
            sources: ['ARBEITNOW'],
            country: 'gb',
            sort: 'match',
          }),
        ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      }
    } finally {
      await close(server);
    }
  });
  it('maps a real fetch headers timeout to TIMEOUT', async () => {
    const server = createServer(() => undefined);
    const port = await listen(server);
    try {
      const provider = new JobProviders(
        config({
          arbeitnowBaseUrl: `http://127.0.0.1:${port}/never-respond`,
          jobsProviderTimeoutMs: 100,
        }),
      );
      await expect(
        provider.search('ARBEITNOW', {
          q: '',
          location: '',
          remoteOnly: false,
          sources: ['ARBEITNOW'],
          country: 'gb',
          sort: 'match',
        }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
    } finally {
      await close(server);
    }
  });
  it('maps a real fetch body timeout after response headers to TIMEOUT', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":[');
    });
    const port = await listen(server);
    try {
      const provider = new JobProviders(
        config({
          arbeitnowBaseUrl: `http://127.0.0.1:${port}/stalled-body`,
          jobsProviderTimeoutMs: 100,
        }),
      );
      await expect(
        provider.search('ARBEITNOW', {
          q: '',
          location: '',
          remoteOnly: false,
          sources: ['ARBEITNOW'],
          country: 'gb',
          sort: 'match',
        }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
    } finally {
      await close(server);
    }
  });
  it('maps a refused connection to UNAVAILABLE', async () => {
    const server = createServer();
    const port = await listen(server);
    await close(server);
    const provider = new JobProviders(
      config({ arbeitnowBaseUrl: `http://127.0.0.1:${port}/refused` }),
    );
    await expect(
      provider.search('ARBEITNOW', {
        q: '',
        location: '',
        remoteOnly: false,
        sources: ['ARBEITNOW'],
        country: 'gb',
        sort: 'match',
      }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
  it('rejects non-JSON, invalid JSON and responses over three megabytes', async () => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/text') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('private response');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(path === '/large' ? ' '.repeat(3 * 1024 * 1024 + 1) : '{invalid');
      }
    });
    const port = await listen(server);
    try {
      for (const path of ['/text', '/invalid', '/large']) {
        const provider = new JobProviders(
          config({ arbeitnowBaseUrl: `http://127.0.0.1:${port}${path}` }),
        );
        await expect(
          provider.search('ARBEITNOW', {
            q: '',
            location: '',
            remoteOnly: false,
            sources: ['ARBEITNOW'],
            country: 'gb',
            sort: 'match',
          }),
        ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      }
    } finally {
      await close(server);
    }
  });
  it('shares one RemoteOK throttle request and enforces 1500ms with an injectable clock', async () => {
    let now = 0;
    const waits: number[] = [];
    const gate = new RemoteOkThrottle(
      () => now,
      (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    );
    let calls = 0;
    const load = () =>
      gate.run(() => {
        calls += 1;
        return Promise.resolve(['feed']);
      });
    const [first, second] = await Promise.all([load(), load()]);
    expect(first).toEqual(second);
    expect(calls).toBe(1);
    await gate.run(() => {
      calls += 1;
      return Promise.resolve([]);
    });
    expect(waits).toEqual([1500]);
    expect(calls).toBe(2);
  });
});
