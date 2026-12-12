import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('CV AI suggestions API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let server: Server;
  let baseUrl = '';
  let reply =
    '{"suggestions":[{"path":"summary","after":"Delivered reliable services","reason":"More concise"}]}';
  let statuses: number[] = [];
  let requests: Array<{ body: string; headers: Record<string, string | string[] | undefined> }> =
    [];
  let stdout: ReturnType<typeof captureStdout>;
  let logs: string[] = [];
  const encryptionKey = Buffer.alloc(32, 9).toString('base64');

  beforeAll(async () => {
    stdout = captureStdout();
    logs = stdout.logs;
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({ body: Buffer.concat(chunks).toString('utf8'), headers: request.headers });
        const status = statuses.shift() ?? 200;
        if (status !== 200) {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end('{"error":{"message":"private fake provider message"}}');
          return;
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'chatcmpl-cv-ai',
            object: 'chat.completion',
            created: 1,
            model: payload.model ?? 'test-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    ({ app, config } = await createTestApp({
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      ENCRYPTION_KEYS: JSON.stringify({ test: encryptionKey }),
      ENCRYPTION_KEY_ID: 'test',
      LOG_LEVEL: 'info',
      AI_REQUEST_LIMIT: '100',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
    requests = [];
    statuses = [];
    reply =
      '{"suggestions":[{"path":"summary","after":"Delivered reliable services","reason":"More concise"}]}';
    logs.length = 0;
  });

  afterAll(async () => {
    try {
      await app.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    } finally {
      stdout.restore();
    }
  });

  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `cv-ai-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'cv-ai-e2e',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
  }

  function request(
    method: 'POST' | 'GET',
    url: string,
    auth?: { cookie: string; csrf: string },
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'POST' ? { origin: config.webOrigin } : {}),
        ...(method === 'POST' && auth ? { 'x-csrf-token': auth.csrf } : {}),
      },
      payload: payload as Record<string, unknown>,
    });
  }

  async function createCv(userId: string, targetJob = '') {
    return prisma.cv.create({
      data: {
        userId,
        title: 'AI review CV',
        background: 'STUDENT',
        targetJob,
        version: 4,
        content: {
          fullName: 'CV_PRIVATE_NAME_9A71',
          contactEmail: 'CV_PRIVATE_EMAIL_9A71@example.test',
          phone: 'CV_PRIVATE_PHONE_9A71',
          location: 'CV_PRIVATE_LOCATION_9A71',
          linkedinUrl: 'https://private.example/CV_PRIVATE_LINK_9A71',
          githubUrl: '',
          referencesText: 'CV_PRIVATE_REFERENCE_9A71',
          achievements: 'CV_PRIVATE_ACHIEVEMENT_9A71',
          publications: [{ title: 'CV_PRIVATE_PUBLICATION_9A71' }],
          certifications: [{ name: 'CV_PRIVATE_CERT_9A71' }],
          headline: 'Engineer',
          summary: 'Built reliable services',
          skills: ['TypeScript', 'SQL'],
          experience: [
            {
              role: 'Engineer',
              company: 'CV_PRIVATE_COMPANY_9A71',
              description: 'Built APIs',
              location: 'Hidden',
            },
          ],
          projects: [
            {
              name: 'Tool',
              techStack: 'Node.js',
              description: 'Made a tool',
              url: 'https://private.example/project',
            },
          ],
          activities: [
            { role: 'Volunteer', organisation: 'Community', description: 'Helped users' },
          ],
          education: [{ degree: 'BSc', major: 'Computing' }],
        },
      },
    });
  }

  async function addProvider(
    auth: { cookie: string; csrf: string },
    displayName = 'CV AI provider',
  ) {
    const response = await request('POST', '/api/v1/ai/providers', auth, {
      kind: 'CUSTOM_OPENAI_COMPATIBLE',
      displayName,
      baseUrl,
      model: 'test-model',
      apiKey: 'test-key-cv-ai',
    });
    expect(response.statusCode).toBe(201);
  }

  it('protects the endpoint, enforces CSRF and Origin, and hides foreign CVs', async () => {
    const id = '00000000-0000-7000-8000-000000000001';
    expect(
      (await request('POST', `/api/v1/cvs/${id}/ai-suggestions`, undefined, { mode: 'IMPROVE' }))
        .statusCode,
    ).toBe(401);
    const owner = await login('cv-ai-owner@example.test');
    const other = await login('cv-ai-other@example.test');
    const cv = await createCv(owner.user.id);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/cvs/${cv.id}/ai-suggestions`,
          headers: { cookie: owner.cookie, origin: config.webOrigin },
          payload: { mode: 'IMPROVE' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/cvs/${cv.id}/ai-suggestions`,
          headers: {
            cookie: owner.cookie,
            origin: 'https://bad.example',
            'x-csrf-token': owner.csrf,
          },
          payload: { mode: 'IMPROVE' },
        })
      ).statusCode,
    ).toBe(403);
    const foreign = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, other, {
      mode: 'IMPROVE',
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('validates body and TAILOR job description and reports missing providers', async () => {
    const auth = await login('cv-ai-config@example.test');
    const cv = await createCv(auth.user.id);
    const noProvider = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(noProvider.statusCode).toBe(422);
    expect(noProvider.body).toContain('AI_NOT_CONFIGURED');
    const noJob = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'TAILOR',
    });
    expect(noJob.statusCode).toBe(400);
    expect(noJob.body).toContain('targetJob');
    const extra = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
      prompt: 'ignored',
    });
    expect(extra.statusCode).toBe(400);
  });

  it('returns server-filled suggestions without changing stored CV data and minimizes provider input', async () => {
    const auth = await login('cv-ai-improve@example.test');
    const cv = await createCv(auth.user.id);
    await addProvider(auth);
    const before = await prisma.cv.findUniqueOrThrow({ where: { id: cv.id } });
    const response = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(response.body)).toMatchObject({
      mode: 'IMPROVE',
      cvVersion: 4,
      suggestions: [
        {
          id: 's1',
          path: 'summary',
          before: 'Built reliable services',
          after: 'Delivered reliable services',
        },
      ],
      skipped: 0,
    });
    const after = await prisma.cv.findUniqueOrThrow({ where: { id: cv.id } });
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.content).toEqual(before.content);
    expect(requests).toHaveLength(1);
    for (const secret of [
      'CV_PRIVATE_NAME_9A71',
      'CV_PRIVATE_EMAIL_9A71',
      'CV_PRIVATE_PHONE_9A71',
      'CV_PRIVATE_LOCATION_9A71',
      'CV_PRIVATE_LINK_9A71',
      'CV_PRIVATE_REFERENCE_9A71',
    ]) {
      expect(requests[0]?.body).not.toContain(secret);
    }
    expect(requests[0]?.body).toContain('Engineer');
    expect(requests[0]?.body).toContain('CV_PRIVATE_COMPANY_9A71');
    const usage = await prisma.aiUsageRecord.findMany({ where: { userId: auth.user.id } });
    expect(usage.map((row) => row.feature)).toEqual(['cv-improve']);
    expect(JSON.stringify(usage)).not.toContain('Built reliable services');
    expect(logs.join('')).not.toContain('CV_PRIVATE_');
    expect(logs.join('')).not.toContain('Delivered reliable services');
  });

  it('sends job text for TAILOR, drops invented numbers and URLs, retries invalid JSON once, and falls through providers', async () => {
    const auth = await login('cv-ai-tailor@example.test');
    const job = 'A long enough job description for a TypeScript backend engineer role.';
    const cv = await createCv(auth.user.id, job);
    await addProvider(auth, 'Primary CV AI provider');
    const tail = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'TAILOR',
    });
    expect(tail.statusCode).toBe(200);
    expect(requests[0]?.body).toContain(job);
    expect(
      await prisma.aiUsageRecord.count({ where: { userId: auth.user.id, feature: 'cv-tailor' } }),
    ).toBe(1);
    const tailorUsage = await prisma.aiUsageRecord.findMany({
      where: { userId: auth.user.id, feature: 'cv-tailor' },
    });
    expect(JSON.stringify(tailorUsage)).not.toContain(job);
    expect(JSON.stringify(tailorUsage)).not.toContain('Built reliable services');

    reply =
      '{"suggestions":[{"path":"summary","after":"Built 900 services at https://invented.example"}]}';
    const rejected = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(JSON.parse(rejected.body)).toMatchObject({ suggestions: [], skipped: 1 });

    reply = 'not json';
    const callsBeforeInvalid = requests.length;
    const invalid = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(invalid.statusCode).toBe(502);
    expect(invalid.body).toContain('AI_INVALID_RESPONSE');
    expect(requests).toHaveLength(callsBeforeInvalid + 2);

    await addProvider(auth, 'Secondary CV AI provider');
    statuses = [500];
    reply = '{"suggestions":[{"path":"summary","after":"Delivered reliable services"}]}';
    const fallback = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(fallback.statusCode).toBe(200);
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const rows = await prisma.aiUsageRecord.findMany({
      where: { userId: auth.user.id, feature: 'cv-improve' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.some((row) => !row.success)).toBe(true);
    expect(rows.some((row) => row.success)).toBe(true);
  });

  it('limits each user to six suggestion requests per minute and keeps logs free of CV, job and model text', async () => {
    const auth = await login('cv-ai-limit@example.test');
    const job = 'A job description that is long enough for the tailor request.';
    const cv = await createCv(auth.user.id, job);
    await addProvider(auth);
    const modelText = 'MODEL_OUTPUT_PRIVATE_9c41';
    reply = JSON.stringify({
      suggestions: [{ path: 'headline', after: 'Experienced engineer', reason: modelText }],
    });
    expect(
      (await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, { mode: 'TAILOR' }))
        .statusCode,
    ).toBe(200);
    expect(requests[0]?.body).toContain(job);
    for (let index = 0; index < 5; index += 1) {
      expect(
        (await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, { mode: 'IMPROVE' }))
          .statusCode,
      ).toBe(200);
    }
    const seventh = await request('POST', `/api/v1/cvs/${cv.id}/ai-suggestions`, auth, {
      mode: 'IMPROVE',
    });
    expect(seventh.statusCode).toBe(429);
    expect(seventh.body).toContain('RATE_LIMITED');
    expect(logs.join('')).not.toContain('CV_PRIVATE_');
    expect(logs.join('')).not.toContain(job);
    expect(logs.join('')).not.toContain(modelText);
    expect(logs.join('')).not.toContain('test-key-cv-ai');
  });
});
