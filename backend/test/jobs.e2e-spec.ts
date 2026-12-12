import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { JobProviders } from '../src/modules/jobs/job-providers';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('Jobs API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let adzuna: Server;
  let arbeitnow: Server;
  let remoteok: Server;
  let adzunaUrl = '';
  let arbeitnowUrl = '';
  let remoteokUrl = '';
  let adzunaKeyReceived = false;
  let adzunaRequests = 0;
  let adzunaStatus = 200;
  let arbeitnowSlow = false;
  let arbeitnowTimer: ReturnType<typeof setTimeout> | null = null;
  let remoteRequests = 0;
  const capture = captureStdout();
  const logs = capture.logs;
  beforeAll(async () => {
    const start = async (server: Server) => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    adzuna = createServer((req, res) => {
      adzunaRequests += 1;
      adzunaKeyReceived = new URL(req.url ?? '/', 'http://localhost').searchParams.has('app_key');
      res.writeHead(adzunaStatus, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            {
              id: 'a1',
              title: 'React Engineer',
              company: { display_name: 'Adzuna Co' },
              location: { display_name: 'London' },
              description: 'Build JavaScript systems',
              redirect_url: 'https://adzuna.example/job/a1',
              created: '2026-12-01T00:00:00Z',
            },
          ],
        }),
      );
    });
    arbeitnow = createServer((_req, res) => {
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                slug: 'b1',
                title: 'TypeScript Engineer',
                company_name: 'Arbeit Co',
                location: 'Anywhere',
                remote: true,
                url: 'https://arbeitnow.example/job/b1',
                description: '<p>Build TypeScript services</p>',
                tags: ['TypeScript'],
                created_at: 1798761600,
              },
            ],
          }),
        );
      };
      if (arbeitnowSlow) arbeitnowTimer = setTimeout(send, 1300);
      else send();
    });
    remoteok = createServer((_req, res) => {
      remoteRequests += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          { legal: 'notice' },
          {
            id: 'r1',
            position: 'Remote Kubernetes Engineer',
            company: 'Remote Co',
            location: 'Worldwide',
            url: 'https://remoteok.example/job/r1',
            description: 'Kubernetes',
            tags: ['Kubernetes'],
            date: '2026-12-01',
          },
        ]),
      );
    });
    adzunaUrl = `${await start(adzuna)}/v1/api`;
    arbeitnowUrl = `${await start(arbeitnow)}/api/job-board-api`;
    remoteokUrl = `${await start(remoteok)}/api`;
    ({ app, config } = await createTestApp({
      ADZUNA_APP_ID: 'test-id',
      ADZUNA_APP_KEY: 'test-adzuna-key',
      ADZUNA_BASE_URL: adzunaUrl,
      ARBEITNOW_BASE_URL: arbeitnowUrl,
      REMOTEOK_BASE_URL: remoteokUrl,
      JOBS_REQUESTS_PER_MINUTE: '20',
      JOBS_PROVIDER_TIMEOUT_MS: '1000',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });
  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    await clearJobsCache();
    JobProviders.resetRemoteOkStateForTests();
    logs.length = 0;
    adzunaKeyReceived = false;
    adzunaRequests = 0;
    adzunaStatus = 200;
    arbeitnowSlow = false;
    if (arbeitnowTimer) clearTimeout(arbeitnowTimer);
    arbeitnowTimer = null;
    remoteRequests = 0;
  });
  afterAll(async () => {
    try {
      await clearJobsCache();
      JobProviders.resetRemoteOkStateForTests();
      await app.close();
      for (const s of [adzuna, arbeitnow, remoteok])
        await new Promise<void>((resolve, reject) =>
          s.close((error) => (error ? reject(error) : resolve())),
        );
    } finally {
      capture.restore();
    }
  });
  async function clearJobsCache() {
    const redis = app.get(RedisService).client;
    const found: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'jobs:v1:*', 'COUNT', 100);
      cursor = next;
      found.push(...keys);
    } while (cursor !== '0');
    for (let offset = 0; offset < found.length; offset += 100) {
      await redis.del(...found.slice(offset, offset + 100));
    }
  }
  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `jobs-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'jobs-e2e',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
  }
  function request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    auth?: { cookie: string; csrf: string },
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'GET' ? {} : { origin: config.webOrigin }),
        ...(method === 'GET' || !auth ? {} : { 'x-csrf-token': auth.csrf }),
      },
      payload: payload as Record<string, unknown>,
    });
  }
  it('requires a session and write Origin/CSRF checks', async () => {
    expect((await request('GET', '/api/v1/jobs/search')).statusCode).toBe(401);
    const auth = await login('owner@example.com');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/jobs/saved',
          headers: { cookie: auth.cookie, origin: config.webOrigin },
          payload: { source: 'ADZUNA', externalId: 'a1' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/jobs/saved',
          headers: {
            cookie: auth.cookie,
            origin: 'https://bad.example',
            'x-csrf-token': auth.csrf,
          },
          payload: { source: 'ADZUNA', externalId: 'a1' },
        })
      ).statusCode,
    ).toBe(403);
  });
  it('merges three providers, calculates real profile matches, caches, and keeps credentials private', async () => {
    const auth = await login('search@example.com');
    const remoteBefore = remoteRequests;
    const profileSearch = await request('GET', '/api/v1/jobs/search?sources=ADZUNA', auth);
    expect((JSON.parse(profileSearch.body) as { queryFromProfile: boolean }).queryFromProfile).toBe(
      true,
    );
    expect(profileSearch.headers['cache-control']).toBe('no-store');
    await prisma.profile.create({
      data: { userId: auth.user.id, headline: 'Software Engineer', location: 'London' },
    });
    await prisma.profileSkill.createMany({
      data: [
        { userId: auth.user.id, name: 'React', nameKey: 'react', sortOrder: 0 },
        { userId: auth.user.id, name: 'TypeScript', nameKey: 'typescript', sortOrder: 1 },
        { userId: auth.user.id, name: 'Kubernetes', nameKey: 'kubernetes', sortOrder: 2 },
      ],
    });
    const profileResults = await request(
      'GET',
      '/api/v1/jobs/search?sources=ADZUNA,ARBEITNOW,REMOTEOK',
      auth,
    );
    const profileBody = JSON.parse(profileResults.body) as {
      jobs: Array<{ score: number | null; matchedSkills: string[] }>;
      queryFromProfile: boolean;
    };
    expect(profileBody.queryFromProfile).toBe(true);
    expect(profileBody.jobs).toHaveLength(3);
    expect(profileBody.jobs.every((job) => job.matchedSkills.length === 1)).toBe(true);
    const profileScores = profileBody.jobs.map((job) => job.score ?? -1);
    expect(
      profileScores.every(
        (score, index) => index === 0 || (profileScores[index - 1] ?? -1) >= score,
      ),
    ).toBe(true);
    const first = await request(
      'GET',
      '/api/v1/jobs/search?q=engineer&sources=ADZUNA,ARBEITNOW,REMOTEOK',
      auth,
    );
    expect(first.statusCode).toBe(200);
    const body = JSON.parse(first.body) as {
      jobs: Array<{ score: number | null }>;
      sources: Array<{ status: string }>;
      queryFromProfile: boolean;
    };
    expect(body.jobs).toHaveLength(3);
    expect(body.jobs.some((job) => job.score !== null)).toBe(true);
    expect(body.sources.every((x) => x.status === 'OK')).toBe(true);
    expect(body.queryFromProfile).toBe(false);
    expect(remoteRequests - remoteBefore).toBe(1);
    expect(first.body.includes('test-adzuna-key')).toBe(false);
    expect(adzunaKeyReceived).toBe(true);
    const before = adzunaRequests;
    await request('GET', '/api/v1/jobs/search?q=engineer&sources=ADZUNA,ARBEITNOW,REMOTEOK', auth);
    expect(adzunaRequests).toBe(before);
    expect(logs.join('').includes('test-adzuna-key')).toBe(false);
  });
  it('saves idempotently, validates notes and scopes saved jobs to their owner', async () => {
    const owner = await login('saved-owner@example.com');
    const other = await login('saved-other@example.com');
    expect(
      (
        await request('POST', '/api/v1/jobs/saved', owner, {
          source: 'ADZUNA',
          externalId: 'not-searched',
        })
      ).statusCode,
    ).toBe(409);
    await request('GET', '/api/v1/jobs/search?q=react&sources=ADZUNA', owner);
    const create = await request('POST', '/api/v1/jobs/saved', owner, {
      source: 'ADZUNA',
      externalId: 'a1',
    });
    expect(create.statusCode).toBe(201);
    const repeated = await request('POST', '/api/v1/jobs/saved', owner, {
      source: 'ADZUNA',
      externalId: 'a1',
    });
    expect(repeated.statusCode).toBe(200);
    const saved = JSON.parse(create.body) as { id: string };
    expect(
      (await request('PATCH', `/api/v1/jobs/saved/${saved.id}`, other, { status: 'APPLIED' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await request('PATCH', `/api/v1/jobs/saved/${saved.id}`, owner, { status: 'UNKNOWN' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request('PATCH', `/api/v1/jobs/saved/${saved.id}`, owner, { notes: `x\0y` }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request('PATCH', `/api/v1/jobs/saved/${saved.id}`, owner, { notes: 'x'.repeat(4001) }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await request('PATCH', `/api/v1/jobs/saved/${saved.id}`, owner, {
          status: 'APPLIED',
          notes: 'reviewed',
        })
      ).statusCode,
    ).toBe(200);
    expect((await request('GET', '/api/v1/jobs/saved', other)).body).not.toContain(saved.id);
    expect((await request('DELETE', `/api/v1/jobs/saved/${saved.id}`, other)).statusCode).toBe(404);
    expect((await request('DELETE', `/api/v1/jobs/saved/${saved.id}`, owner)).statusCode).toBe(204);
    expect(logs.join('').includes('reviewed')).toBe(false);
    expect(logs.join('').includes('React Engineer')).toBe(false);
    expect(
      (
        await request('POST', '/api/v1/jobs/saved', owner, {
          source: 'ADZUNA',
          externalId: 'missing',
          snapshot: {},
        })
      ).statusCode,
    ).toBe(400);
  });
  it('returns partial source results, enforces filters, and shares the Remote OK feed across users', async () => {
    const firstUser = await login('filters-a@example.com');
    const secondUser = await login('filters-b@example.com');
    const remoteBefore = remoteRequests;
    const first = await request(
      'GET',
      '/api/v1/jobs/search?q=kubernetes&sources=REMOTEOK',
      firstUser,
    );
    expect((JSON.parse(first.body) as { total: number }).total).toBe(1);
    const second = await request(
      'GET',
      '/api/v1/jobs/search?q=kubernetes&sources=REMOTEOK',
      secondUser,
    );
    expect((JSON.parse(second.body) as { total: number }).total).toBe(1);
    expect(remoteRequests - remoteBefore).toBe(1);
    const filtered = await request(
      'GET',
      '/api/v1/jobs/search?q=react&location=London&remoteOnly=true&sources=ADZUNA&sort=date',
      firstUser,
    );
    expect((JSON.parse(filtered.body) as { total: number }).total).toBe(0);
    expect(
      (await request('GET', '/api/v1/jobs/search?q=react&unknown=value', firstUser)).statusCode,
    ).toBe(400);
    adzunaStatus = 500;
    arbeitnowSlow = true;
    const partial = await request(
      'GET',
      '/api/v1/jobs/search?q=reactfailure&sources=ADZUNA,ARBEITNOW,REMOTEOK',
      firstUser,
    );
    const statuses = (
      JSON.parse(partial.body) as { sources: Array<{ source: string; status: string }> }
    ).sources;
    expect(statuses.find((x) => x.source === 'ADZUNA')?.status).toBe('UNAVAILABLE');
    expect(statuses.find((x) => x.source === 'ARBEITNOW')?.status).toBe('TIMEOUT');
    expect(statuses.find((x) => x.source === 'REMOTEOK')?.status).toBe('OK');
  });
  it('limits searches, enforces saved-job capacity and cascades saved rows on user deletion', async () => {
    const owner = await login('limits@example.com');
    await request('GET', '/api/v1/jobs/search?q=react&sources=ADZUNA', owner);
    for (let index = 0; index < 200; index += 1) {
      await prisma.userJob.create({
        data: {
          userId: owner.user.id,
          source: 'ADZUNA',
          externalId: `seed-${index}`,
          snapshot: { title: 'Seed', url: 'https://example.test' },
        },
      });
    }
    const limit = await request('POST', '/api/v1/jobs/saved', owner, {
      source: 'ADZUNA',
      externalId: 'a1',
    });
    expect(limit.statusCode).toBe(422);
    for (let index = 0; index < 19; index += 1) {
      const response = await request('GET', '/api/v1/jobs/search?q=react&sources=REMOTEOK', owner);
      expect(response.statusCode).toBe(200);
    }
    const limitedSearch = await request(
      'GET',
      '/api/v1/jobs/search?q=react&sources=REMOTEOK',
      owner,
    );
    expect(limitedSearch.statusCode).toBe(429);
    await prisma.user.delete({ where: { id: owner.user.id } });
    expect(await prisma.userJob.count({ where: { userId: owner.user.id } })).toBe(0);
  });
  it('rejects invalid saved-job checks at the database boundary', async () => {
    const owner = await login('checks@example.com');
    await expect(
      prisma.userJob.create({
        data: { userId: owner.user.id, source: 'ADZUNA', externalId: 'bad-snapshot', snapshot: [] },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.userJob.create({
        data: {
          userId: owner.user.id,
          source: 'ADZUNA',
          externalId: 'bad-notes',
          snapshot: {},
          notes: 'x'.repeat(4001),
        },
      }),
    ).rejects.toThrow();
  });
});
