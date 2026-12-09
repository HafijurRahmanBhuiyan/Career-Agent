import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

interface CvEnvelope {
  cv: {
    id: string;
    title: string;
    background: string;
    hiddenSections: string[];
    targetJob: string;
    content: { fullName: string; education: unknown[]; [key: string]: unknown };
  };
  version: number;
}

function parseJson<T>(body: string): T {
  return JSON.parse(body) as T;
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true });
  const document = await loadingTask.promise;
  try {
    const pages: string[] = [];
    for (let page = 1; page <= document.numPages; page += 1) {
      const content = await (await document.getPage(page)).getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }
    return pages.join('\n');
  } finally {
    await loadingTask.destroy();
  }
}

describe('CV API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let logs: string[];
  let stdoutCapture: ReturnType<typeof captureStdout>;
  let originalLogLevel: string | undefined;

  beforeAll(async () => {
    originalLogLevel = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'info';
    stdoutCapture = captureStdout();
    logs = stdoutCapture.logs;
    ({ app, config } = await createTestApp({
      RATE_LIMIT_MAX: '1000',
      AUTH_RATE_LIMIT_MAX: '1000',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });
  beforeEach(async () => resetAuthDatabase(prisma));
  beforeEach(() => {
    logs.length = 0;
  });
  afterAll(async () => {
    try {
      await app.close();
    } finally {
      stdoutCapture.restore();
      if (originalLogLevel === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = originalLogLevel;
    }
  });

  async function login(email: string) {
    const user = await prisma.user.create({
      data: {
        googleSub: `cv-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'cv-e2e',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
  }
  function request(
    method: string,
    url: string,
    auth?: { cookie: string; csrf: string },
    payload?: unknown,
    origin = config.webOrigin,
  ) {
    return app.inject({
      method: method as 'GET',
      url,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'GET' ? {} : { origin }),
        ...(method === 'GET' || !auth ? {} : { 'x-csrf-token': auth.csrf }),
      },
      payload: payload as Record<string, unknown>,
    });
  }
  const profileBody = (version: number, name: string) => ({
    version,
    background: 'STUDENT',
    fullName: name,
    headline: 'Engineer',
    contactEmail: `${name.toLowerCase()}@example.com`,
    phone: '',
    location: '',
    linkedinUrl: '',
    githubUrl: '',
    summary: 'Profile summary',
    achievements: '',
    referencesText: '',
    hiddenSections: ['projects'],
    skills: ['TypeScript'],
    languages: ['English'],
    education: [
      {
        level: 'BACHELOR',
        institute: `${name} University`,
        degree: 'BSc',
        major: 'Computing',
        passingYear: 2020,
        resultScale: 'CGPA_4',
        resultValue: '3.8',
        thesis: '',
      },
    ],
    experience: [
      {
        company: `${name} Labs`,
        role: 'Engineer',
        employmentType: 'FULL_TIME',
        location: 'Remote',
        startMonth: '2021-01',
        endMonth: null,
        isCurrent: true,
        description: 'Built software',
      },
    ],
    projects: [{ name: `${name} Project`, techStack: 'TS', url: '', description: 'Made a tool' }],
    certifications: [],
    activities: [],
    publications: [],
  });
  const content = (name = 'Ada') => {
    const value: Record<string, unknown> = { ...profileBody(1, name) };
    delete value.version;
    delete value.background;
    delete value.hiddenSections;
    return value;
  };

  it('protects all CV routes and enforces Origin and CSRF for writes', async () => {
    const id = '00000000-0000-7000-8000-000000000001';
    const idPath = '/api/v1/cvs/' + id;
    const anonymousRoutes: Array<[string, string]> = [
      ['GET', '/api/v1/cvs'],
      ['POST', '/api/v1/cvs'],
      ['GET', idPath],
      ['PUT', idPath],
      ['DELETE', idPath],
      ['POST', idPath + '/duplicate'],
      ['POST', idPath + '/refresh-from-profile'],
      ['GET', idPath + '/pdf'],
    ];
    for (const [method, path] of anonymousRoutes) {
      expect((await request(method, path)).statusCode).toBe(401);
    }
    const auth = await login('guards@example.com');
    const stateChanges: Array<[string, string, unknown]> = [
      ['POST', '/api/v1/cvs', { title: 'A' }],
      ['PUT', idPath, {}],
      ['DELETE', idPath, null],
      ['POST', idPath + '/duplicate', null],
      ['POST', idPath + '/refresh-from-profile', { version: 1 }],
    ];
    for (const [method, url, payload] of stateChanges) {
      expect(
        (
          await app.inject({
            method: method as 'POST',
            url,
            headers: { cookie: auth.cookie },
            payload: payload as Record<string, unknown>,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: method as 'POST',
            url,
            headers: {
              cookie: auth.cookie,
              origin: 'https://bad.example',
              'x-csrf-token': auth.csrf,
            },
            payload: payload as Record<string, unknown>,
          })
        ).statusCode,
      ).toBe(403);
    }
  });

  it('creates a profile snapshot, refreshes explicitly, duplicates, and fully replaces with version checks', async () => {
    const auth = await login('owner@example.com');
    const profile = await request('PUT', '/api/v1/profile', auth, profileBody(0, 'Ada'));
    expect(profile.statusCode).toBe(200);
    const savedProfile = parseJson<{ version: number }>(profile.body);
    const created = await request('POST', '/api/v1/cvs', auth, { title: '  First CV  ' });
    expect(created.statusCode).toBe(201);
    const initial = parseJson<CvEnvelope>(created.body);
    expect(initial).toMatchObject({
      version: 1,
      cv: { title: 'First CV', background: 'STUDENT', hiddenSections: ['projects'] },
    });
    expect(initial.cv.content.fullName).toBe('Ada');
    expect(initial.cv.content.education[0]).not.toHaveProperty('id');
    expect((await request('GET', '/api/v1/cvs', auth)).body).toContain('First CV');

    const changedProfile = await request('PUT', '/api/v1/profile', auth, {
      ...profileBody(savedProfile.version, 'Changed Profile'),
      contactEmail: 'changed-profile@example.com',
    });
    expect(changedProfile.statusCode).toBe(200);
    const cvUrl = '/api/v1/cvs/' + String(initial.cv.id);
    const snapshot = await request('GET', cvUrl, auth);
    expect(parseJson<CvEnvelope>(snapshot.body).cv.content.fullName).toBe('Ada');
    const updated = await request('PUT', cvUrl, auth, {
      version: 1,
      title: 'Renamed CV',
      background: 'PROFESSIONAL',
      hiddenSections: ['projects'],
      targetJob: 'Job description',
      content: {
        ...content(),
        summary: 'CV summary',
        projects: [{ name: 'HIDDEN-CV-TEXT-MARKER', description: 'hidden text' }],
      },
    });
    expect(updated.statusCode).toBe(200);
    const duplicate = await request('POST', cvUrl + '/duplicate', auth);
    expect(duplicate.statusCode).toBe(201);
    const duplicateCv = parseJson<CvEnvelope>(duplicate.body).cv;
    const replacedCv = parseJson<CvEnvelope>(updated.body).cv;
    expect(duplicateCv).toMatchObject({
      title: 'Copy of Renamed CV',
      background: replacedCv.background,
      hiddenSections: replacedCv.hiddenSections,
      targetJob: replacedCv.targetJob,
      content: replacedCv.content,
    });
    const refresh = await request('POST', cvUrl + '/refresh-from-profile', auth, { version: 2 });
    expect(refresh.statusCode).toBe(200);
    expect(parseJson<CvEnvelope>(refresh.body)).toMatchObject({
      version: 3,
      cv: {
        title: 'Renamed CV',
        background: 'PROFESSIONAL',
        hiddenSections: ['projects'],
        targetJob: 'Job description',
        content: { fullName: 'Changed Profile' },
      },
    });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const pdf = await request('GET', cvUrl + '/pdf', auth);
      expect(pdf.statusCode).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
      expect(pdf.headers['content-disposition']).toContain('attachment');
      expect(pdf.headers['content-disposition']).toContain('filename="Renamed CV.pdf"');
      expect(pdf.headers['content-disposition']).toContain("filename*=UTF-8''Renamed%20CV.pdf");
      expect(pdf.headers['cache-control']).toBe('no-store');
      expect(pdf.headers['x-content-type-options']).toBe('nosniff');
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      if (attempt === 0) {
        const pdfText = await extractPdfText(pdf.rawPayload);
        expect(pdfText).not.toContain('Changed Profile Project');
        expect(pdfText).not.toContain('PROJECTS');
      }
    }
    const rateLimitedPdf = await request('GET', cvUrl + '/pdf', auth);
    expect(rateLimitedPdf.statusCode).toBe(429);
    expect(parseJson<{ error: { code: string } }>(rateLimitedPdf.body).error.code).toBe(
      'RATE_LIMITED',
    );
    const stale = await request('PUT', cvUrl, auth, {
      version: 2,
      title: 'Stale',
      background: 'STUDENT',
      hiddenSections: ['projects'],
      targetJob: '',
      content: content(),
    });
    expect(stale.statusCode).toBe(409);
    expect(parseJson<{ error: { code: string } }>(stale.body).error.code).toBe('CONFLICT');
    const before = await request('GET', cvUrl, auth);
    const incomplete = await request('PUT', cvUrl, auth, {
      version: 3,
      title: 'Invalid',
      background: 'STUDENT',
      hiddenSections: [],
      targetJob: '',
      content: { ...content(), userId: auth.user.id },
    });
    expect(incomplete.statusCode).toBe(400);
    expect(parseJson<{ error: { code: string } }>(incomplete.body).error.code).toBe(
      'VALIDATION_ERROR',
    );
    expect(
      parseJson<{ error: { details: unknown[] } }>(incomplete.body).error.details.length,
    ).toBeGreaterThan(0);
    const noVersion: Record<string, unknown> = {
      version: 3,
      title: 'Missing version',
      background: 'STUDENT',
      hiddenSections: [],
      targetJob: '',
      content: content(),
    };
    delete noVersion.version;
    const missingVersion = await request('PUT', cvUrl, auth, noVersion);
    expect(missingVersion.statusCode).toBe(400);
    expect(parseJson<{ error: { code: string } }>(missingVersion.body).error.code).toBe(
      'VALIDATION_ERROR',
    );
    const missingTitle: Record<string, unknown> = {
      version: 3,
      background: 'STUDENT',
      hiddenSections: [],
      targetJob: '',
      content: content(),
    };
    const missingTopLevel = await request('PUT', cvUrl, auth, missingTitle);
    expect(missingTopLevel.statusCode).toBe(400);
    expect(parseJson<{ error: { code: string } }>(missingTopLevel.body).error.code).toBe(
      'VALIDATION_ERROR',
    );
    expect((await request('GET', cvUrl, auth)).body).toBe(before.body);
    expect((await request('DELETE', cvUrl, auth)).statusCode).toBe(204);
    expect((await request('GET', cvUrl, auth)).statusCode).toBe(404);
  });

  it('does not log CV text during create, replace, refresh, duplicate, or PDF download', async () => {
    const auth = await login('log-redaction@example.com');
    const markers = [
      'CV_CREATE_TITLE_MARKER_31f4',
      'CV_CREATE_SUMMARY_MARKER_31f4',
      'CV_PUT_TITLE_MARKER_31f4',
      'CV_PUT_SUMMARY_MARKER_31f4',
      'CV_PUT_TARGET_MARKER_31f4',
      'CV_REFRESH_SUMMARY_MARKER_31f4',
    ];
    const createProfile = await request('PUT', '/api/v1/profile', auth, {
      ...profileBody(0, 'Logger'),
      summary: markers[1],
    });
    expect(createProfile.statusCode).toBe(200);
    const created = await request('POST', '/api/v1/cvs', auth, { title: markers[0] });
    expect(created.statusCode).toBe(201);
    const id = parseJson<CvEnvelope>(created.body).cv.id;
    const cvUrl = `/api/v1/cvs/${id}`;

    const replaced = await request('PUT', cvUrl, auth, {
      version: 1,
      title: markers[2],
      background: 'STUDENT',
      hiddenSections: [],
      targetJob: markers[4],
      content: { ...content('Logger'), summary: markers[3] },
    });
    expect(replaced.statusCode).toBe(200);

    const profileRefresh = await request('PUT', '/api/v1/profile', auth, {
      ...profileBody(1, 'Logger'),
      summary: markers[5],
    });
    expect(profileRefresh.statusCode).toBe(200);
    const refreshed = await request('POST', `${cvUrl}/refresh-from-profile`, auth, { version: 2 });
    expect(refreshed.statusCode).toBe(200);
    expect(parseJson<CvEnvelope>(refreshed.body).cv.content.summary).toBe(markers[5]);
    const duplicate = await request('POST', `${cvUrl}/duplicate`, auth);
    expect(duplicate.statusCode).toBe(201);
    expect(parseJson<CvEnvelope>(duplicate.body).cv.title).toBe(`Copy of ${markers[2]}`);
    const pdf = await request('GET', `${cvUrl}/pdf`, auth);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const captured = logs.join('\n');
    expect(captured).toContain('/api/v1/cvs');
    expect(captured).toContain(`${cvUrl}/pdf`);
    expect(captured).toContain('"statusCode":200');
    expect(captured).not.toContain(auth.csrf);
    const sessionCookieValue = auth.cookie.split('=')[1];
    expect(captured).not.toContain(sessionCookieValue);
    for (const marker of markers) expect(captured).not.toContain(marker);
  });

  it('returns 422 without a profile, limits CV count, and hides another owner’s CV', async () => {
    const alice = await login('alice@example.com');
    const bob = await login('bob@example.com');
    const noProfile = await request('POST', '/api/v1/cvs', alice, { title: 'Missing profile' });
    expect(noProfile.statusCode).toBe(422);
    expect(parseJson<{ error: { code: string } }>(noProfile.body).error.code).toBe(
      'PROFILE_REQUIRED',
    );
    await request('PUT', '/api/v1/profile', alice, profileBody(0, 'Alice'));
    await request('PUT', '/api/v1/profile', bob, profileBody(0, 'Bob'));
    const own = await request('POST', '/api/v1/cvs', alice, { title: 'Alice CV' });
    const id = parseJson<CvEnvelope>(own.body).cv.id;
    const cvPath = '/api/v1/cvs/' + id;
    const aliceBefore = await request('GET', cvPath, alice);
    const foreignRoutes: Array<[string, string, unknown]> = [
      ['GET', cvPath, null],
      [
        'PUT',
        cvPath,
        {
          version: 1,
          title: 'Stolen',
          background: 'STUDENT',
          hiddenSections: [],
          targetJob: '',
          content: content('Bob'),
        },
      ],
      ['DELETE', cvPath, null],
      ['POST', cvPath + '/duplicate', null],
      ['POST', cvPath + '/refresh-from-profile', { version: 1 }],
      ['GET', cvPath + '/pdf', null],
    ];
    for (const [method, path, payload] of foreignRoutes) {
      const response = await request(method, path, bob, payload);
      expect(response.statusCode).toBe(404);
      expect(parseJson<{ error: { code: string } }>(response.body).error.code).toBe('NOT_FOUND');
    }
    expect((await request('GET', cvPath, alice)).body).toBe(aliceBefore.body);
    for (let i = 1; i < 20; i += 1)
      await request('POST', '/api/v1/cvs', alice, { title: `CV ${i}` });
    const limit = await request('POST', '/api/v1/cvs', alice, { title: '21st' });
    expect(limit.statusCode).toBe(422);
    expect(parseJson<{ error: { code: string } }>(limit.body).error.code).toBe('LIMIT_REACHED');
    expect(
      parseJson<{ items: unknown[] }>((await request('GET', '/api/v1/cvs', bob)).body).items,
    ).toHaveLength(0);
  });

  it('rejects missing top-level fields and invalid content without modifying the CV', async () => {
    const auth = await login('validation@example.com');
    await request('PUT', '/api/v1/profile', auth, profileBody(0, 'Valid'));
    const id = parseJson<CvEnvelope>(
      (await request('POST', '/api/v1/cvs', auth, { title: 'Valid CV' })).body,
    ).cv.id;
    const before = (await request('GET', `/api/v1/cvs/${id}`, auth)).body;
    const invalid = {
      version: 1,
      title: 'Changed',
      background: 'STUDENT',
      hiddenSections: [],
      targetJob: '',
      content: { ...content(), projects: [{ name: 'Bad URL', url: 'javascript:alert(1)' }] },
    };
    const invalidCases = [
      invalid,
      { ...invalid, background: 'ALIEN', content: content() },
      { ...invalid, content: { ...content(), summary: 'x'.repeat(3001) } },
      { ...invalid, content: { ...content(), fullName: 'A\u0000da' } },
      {
        ...invalid,
        content: {
          ...content(),
          education: Array.from({ length: 16 }, () => ({ level: 'BACHELOR' })),
        },
      },
    ];
    for (const payload of invalidCases) {
      const response = await request('PUT', `/api/v1/cvs/${id}`, auth, payload);
      expect(response.statusCode).toBe(400);
      expect(parseJson<{ error: { code: string } }>(response.body).error.code).toBe(
        'VALIDATION_ERROR',
      );
    }
    const missingSkills = content();
    delete missingSkills.skills;
    const missingSkill = await request('PUT', `/api/v1/cvs/${id}`, auth, {
      ...invalid,
      content: missingSkills,
    });
    expect(missingSkill.statusCode).toBe(400);
    expect(parseJson<{ error: { code: string } }>(missingSkill.body).error.code).toBe(
      'VALIDATION_ERROR',
    );
    expect((await request('GET', `/api/v1/cvs/${id}`, auth)).body).toBe(before);
  });

  it('serializes concurrent creates at the 20 CV limit', async () => {
    const auth = await login('capacity@example.com');
    await request('PUT', '/api/v1/profile', auth, profileBody(0, 'Capacity'));
    for (let index = 0; index < 19; index += 1) {
      expect(
        (await request('POST', '/api/v1/cvs', auth, { title: `CV ${index}` })).statusCode,
      ).toBe(201);
    }
    const results = await Promise.all([
      request('POST', '/api/v1/cvs', auth, { title: 'Concurrent A' }),
      request('POST', '/api/v1/cvs', auth, { title: 'Concurrent B' }),
    ]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([201, 422]);
    const rejected = results.find(({ statusCode }) => statusCode === 422);
    expect(rejected).toBeDefined();
    expect(parseJson<{ error: { code: string } }>(rejected!.body).error.code).toBe('LIMIT_REACHED');
    expect(
      parseJson<{ items: unknown[] }>((await request('GET', '/api/v1/cvs', auth)).body).items,
    ).toHaveLength(20);
  });

  it('enforces database checks and cascades CV deletion with its user', async () => {
    const auth = await login('cascade@example.com');
    await request('PUT', '/api/v1/profile', auth, profileBody(0, 'Cascade'));
    await request('POST', '/api/v1/cvs', auth, { title: 'Cascade CV' });
    const values = [
      { title: ' ', version: 1, content: { ok: true } },
      { title: 'Bad version', version: 0, content: { ok: true } },
      { title: 'Bad content', version: 1, content: [] },
    ];
    for (const row of values) {
      await expect(prisma.$executeRaw`
        INSERT INTO "cvs" ("id", "user_id", "title", "background", "content", "version", "updated_at")
        VALUES (${crypto.randomUUID()}::uuid, ${auth.user.id}::uuid, ${row.title}, 'STUDENT'::"ProfileBackground", ${JSON.stringify(row.content)}::jsonb, ${row.version}, NOW())
      `).rejects.toThrow();
    }
    await prisma.user.delete({ where: { id: auth.user.id } });
    expect(await prisma.cv.count({ where: { userId: auth.user.id } })).toBe(0);
  });
});
