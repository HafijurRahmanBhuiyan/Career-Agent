import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PinoLogger } from 'nestjs-pino';
import { ProfileBackground, ResultScale, UserRole } from '../src/generated/prisma/client';
import { AppConfig } from '../src/config/config.schema';
import { PrismaService } from '../src/prisma/prisma.service';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { createTestApp, resetAuthDatabase } from './test-utils';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
    requestId: string;
  };
}

interface ProfileBody {
  profile: {
    background: string;
    fullName: string;
    headline: string;
    contactEmail: string;
    phone: string;
    location: string;
    linkedinUrl: string;
    githubUrl: string;
    summary: string;
    achievements: string;
    referencesText: string;
    hiddenSections: string[];
    skills: string[];
    languages: string[];
    education: Array<Record<string, unknown>>;
    experience: Array<Record<string, unknown>>;
    projects: Array<Record<string, unknown>>;
    certifications: Array<Record<string, unknown>>;
    activities: Array<Record<string, unknown>>;
    publications: Array<Record<string, unknown>>;
  };
  version: number;
}

function parseJson<T>(body: string): T {
  return JSON.parse(body) as T;
}

function fullBody(version: number) {
  return {
    version,
    background: 'PROFESSIONAL',
    fullName: 'Ada Lovelace',
    headline: 'Engineer',
    contactEmail: 'ada@example.com',
    phone: '+1 555 0100',
    location: 'London',
    linkedinUrl: 'https://linkedin.com/in/ada',
    githubUrl: 'https://github.com/ada',
    summary: 'Analytical engine pioneer.',
    achievements: 'First programmer.',
    referencesText: 'Available on request.',
    hiddenSections: ['projects', 'references'],
    skills: ['React', 'react', ''],
    languages: ['English (Fluent)', ''],
    education: [
      {
        level: 'MASTER',
        institute: 'First Institute',
        degree: 'MSc',
        major: 'Computer Science',
        passingYear: 2024,
        resultScale: 'CGPA_4',
        resultValue: '3.80',
        thesis: 'Engines',
      },
      { level: 'BACHELOR' },
      {
        level: 'HSC',
        institute: 'Second Institute',
        degree: 'Science',
        major: 'Science',
        passingYear: 2020,
        resultValue: '5.00',
      },
    ],
    experience: [
      {
        company: 'Analytical Engines',
        role: 'Engineer',
        employmentType: 'FULL_TIME',
        location: 'London',
        startMonth: '2021-01',
        endMonth: '2022-02',
        isCurrent: false,
        description: 'Built engines',
      },
      { employmentType: 'CONTRACT' },
    ],
    projects: [
      { name: 'Project One', techStack: 'TS', url: 'https://example.com/one', description: 'One' },
      { name: 'Project Two', techStack: 'JS', url: '', description: 'Two' },
    ],
    certifications: [{ name: 'Cert', issuer: 'Issuer', year: '2022' }],
    activities: [{ organisation: 'Club', role: 'Lead', period: '2021', description: 'Led' }],
    publications: [{ title: 'Paper', venue: 'Journal', year: '2023' }],
  };
}

describe('Profile (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let sessions: SessionService;
  let config: AppConfig;

  beforeAll(async () => {
    ({ app, config } = await createTestApp({ RATE_LIMIT_MAX: '1000' }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  async function sessionFor(email = 'profile.user@gmail.com', role: UserRole = UserRole.USER) {
    const user = await prisma.user.create({
      data: {
        googleSub: `google-sub-${email}`,
        email,
        emailVerified: true,
        name: 'Profile User',
        role,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'profile-e2e',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrfToken: session.csrfToken,
    };
  }

  function put(
    cookie: string | null,
    csrfToken: string | null,
    payload: unknown,
    origin: string | null = config.webOrigin,
  ) {
    return app.inject({
      method: 'PUT',
      url: '/api/v1/profile',
      headers: {
        ...(cookie === null ? {} : { cookie }),
        ...(csrfToken === null ? {} : { 'x-csrf-token': csrfToken }),
        ...(origin === null ? {} : { origin }),
      },
      payload: payload as Record<string, unknown>,
    });
  }

  function get(cookie: string | null) {
    return app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: cookie === null ? undefined : { cookie },
    });
  }

  async function counts(userId: string) {
    const [profiles, education, experiences, projects, items, skills, languages] =
      await Promise.all([
        prisma.profile.count({ where: { userId } }),
        prisma.education.count({ where: { userId } }),
        prisma.experience.count({ where: { userId } }),
        prisma.project.count({ where: { userId } }),
        prisma.profileItem.count({ where: { userId } }),
        prisma.profileSkill.count({ where: { userId } }),
        prisma.profileLanguage.count({ where: { userId } }),
      ]);
    return { profiles, education, experiences, projects, items, skills, languages };
  }

  it('returns 401 for unauthenticated GET and PUT', async () => {
    const getResponse = await get(null);
    expect(getResponse.statusCode).toBe(401);

    const putResponse = await put(null, null, { version: 0 });
    expect(putResponse.statusCode).toBe(401);
    expect(parseJson<ErrorEnvelope>(putResponse.body).error.code).toBe('UNAUTHORIZED');
  });

  it('rejects PUT without CSRF, without Origin, or with a foreign Origin', async () => {
    const session = await sessionFor();

    const noCsrf = await put(session.cookie, null, { version: 0 });
    expect(noCsrf.statusCode).toBe(403);

    const noOrigin = await put(session.cookie, session.csrfToken, { version: 0 }, null);
    expect(noOrigin.statusCode).toBe(403);

    const foreignOrigin = await put(
      session.cookie,
      session.csrfToken,
      { version: 0 },
      'https://evil.example',
    );
    expect(foreignOrigin.statusCode).toBe(403);
  });

  it('returns an empty default profile with version 0 without creating rows', async () => {
    const session = await sessionFor();

    const response = await get(session.cookie);
    const body = parseJson<ProfileBody>(response.body);

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(body.version).toBe(0);
    expect(body.profile).toMatchObject({
      background: 'STUDENT',
      fullName: '',
      hiddenSections: [],
      skills: [],
      languages: [],
      education: [],
      experience: [],
      projects: [],
      certifications: [],
      activities: [],
      publications: [],
    });
    expect(await counts(session.user.id)).toEqual({
      profiles: 0,
      education: 0,
      experiences: 0,
      projects: 0,
      items: 0,
      skills: 0,
      languages: 0,
    });
  });

  it('replaces a full profile, preserves order, drops blanks and matches database counts', async () => {
    const session = await sessionFor();

    const response = await put(session.cookie, session.csrfToken, fullBody(0));
    const body = parseJson<ProfileBody>(response.body);

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(body.version).toBe(1);
    expect(body.profile.background).toBe(ProfileBackground.PROFESSIONAL);
    expect(body.profile.fullName).toBe('Ada Lovelace');
    expect(body.profile.education.map((entry) => entry.institute)).toEqual([
      'First Institute',
      'Second Institute',
    ]);
    expect(body.profile.projects.map((entry) => entry.name)).toEqual([
      'Project One',
      'Project Two',
    ]);
    expect(body.profile.skills).toEqual(['React']);
    expect(body.profile.languages).toEqual(['English (Fluent)']);
    expect(body.profile.education[0]).toMatchObject({
      level: 'MASTER',
      passingYear: 2024,
      resultScale: ResultScale.CGPA_4,
      resultValue: '3.80',
    });
    expect(body.profile.experience).toHaveLength(1);
    expect(body.profile.experience[0]).toMatchObject({
      startMonth: '2021-01',
      endMonth: '2022-02',
      isCurrent: false,
    });
    expect(await counts(session.user.id)).toEqual({
      profiles: 1,
      education: 2,
      experiences: 1,
      projects: 2,
      items: 3,
      skills: 1,
      languages: 1,
    });

    const fetched = await get(session.cookie);
    expect(parseJson<ProfileBody>(fetched.body)).toEqual(body);
  });

  it('increments the version, fully replaces children, and rejects stale or missing versions', async () => {
    const session = await sessionFor();
    const first = await put(session.cookie, session.csrfToken, fullBody(0));
    expect(first.statusCode).toBe(200);

    const second = await put(session.cookie, session.csrfToken, {
      ...fullBody(1),
      fullName: 'Replacement',
      education: [{ level: 'PHD', institute: 'Only Institute' }],
      experience: [],
      projects: [],
      certifications: [],
      activities: [],
      publications: [],
      skills: [],
      languages: [],
    });
    const secondBody = parseJson<ProfileBody>(second.body);
    expect(second.statusCode).toBe(200);
    expect(secondBody.version).toBe(2);
    expect(secondBody.profile.fullName).toBe('Replacement');
    expect(secondBody.profile.education).toHaveLength(1);
    expect(await counts(session.user.id)).toEqual({
      profiles: 1,
      education: 1,
      experiences: 0,
      projects: 0,
      items: 0,
      skills: 0,
      languages: 0,
    });

    const before = parseJson<ProfileBody>((await get(session.cookie)).body);
    const stale = await put(session.cookie, session.csrfToken, {
      ...fullBody(1),
      fullName: 'Stale',
    });
    expect(stale.statusCode).toBe(409);
    expect(parseJson<ErrorEnvelope>(stale.body).error.code).toBe('CONFLICT');

    const missingPayload = fullBody(1) as Record<string, unknown>;
    delete missingPayload.version;
    const missing = await put(session.cookie, session.csrfToken, missingPayload);
    expect(missing.statusCode).toBe(400);
    expect(parseJson<ErrorEnvelope>(missing.body).error.code).toBe('VALIDATION_ERROR');

    const after = parseJson<ProfileBody>((await get(session.cookie)).body);
    expect(after).toEqual(before);
  });

  it('rejects an omitted required skills field without changing stored data', async () => {
    const session = await sessionFor();
    expect((await put(session.cookie, session.csrfToken, fullBody(0))).statusCode).toBe(200);
    const before = parseJson<ProfileBody>((await get(session.cookie)).body);
    const incomplete = fullBody(before.version) as Record<string, unknown>;
    delete incomplete.skills;

    const response = await put(session.cookie, session.csrfToken, incomplete);
    const error = parseJson<ErrorEnvelope>(response.body);
    const after = parseJson<ProfileBody>((await get(session.cookie)).body);

    expect(response.statusCode).toBe(400);
    expect(error.error.code).toBe('VALIDATION_ERROR');
    expect(error.error.details?.some(({ field }) => field === 'skills')).toBe(true);
    expect(after).toEqual(before);
  });

  it('allows exactly one of two simultaneous PUTs with the same version', async () => {
    const session = await sessionFor();
    expect((await put(session.cookie, session.csrfToken, fullBody(0))).statusCode).toBe(200);

    const [first, second] = await Promise.all([
      put(session.cookie, session.csrfToken, { ...fullBody(1), fullName: 'Concurrent A' }),
      put(session.cookie, session.csrfToken, { ...fullBody(1), fullName: 'Concurrent B' }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const after = parseJson<ProfileBody>((await get(session.cookie)).body);
    expect(after.version).toBe(2);
    expect(['Concurrent A', 'Concurrent B']).toContain(after.profile.fullName);
  });

  it('rejects invalid profile payloads with field details', async () => {
    const session = await sessionFor();
    expect((await put(session.cookie, session.csrfToken, fullBody(0))).statusCode).toBe(200);
    const version = 1;

    const cases: Array<[string, Record<string, unknown>]> = [
      ['unknown userId', { ...fullBody(version), userId: 'attacker' }],
      ['unknown role', { ...fullBody(version), role: 'ADMIN' }],
      ['entry id', { ...fullBody(version), education: [{ id: 'client-id', institute: 'X' }] }],
      [
        'too many entries',
        {
          ...fullBody(version),
          education: Array.from({ length: 16 }, (_, index) => ({
            level: 'BACHELOR',
            institute: `Institute ${index}`,
          })),
        },
      ],
      ['over-long string', { ...fullBody(version), fullName: 'x'.repeat(201) }],
      [
        'javascript URL',
        { ...fullBody(version), projects: [{ name: 'Bad', url: 'javascript:alert(1)' }] },
      ],
      ['bad enum', { ...fullBody(version), background: 'ALIEN' }],
      [
        'CGPA out of range',
        {
          ...fullBody(version),
          education: [{ level: 'BACHELOR', resultScale: 'CGPA_4', resultValue: '4.50' }],
        },
      ],
      [
        'end month before start month',
        {
          ...fullBody(version),
          experience: [{ company: 'C', startMonth: '2024-05', endMonth: '2024-04' }],
        },
      ],
      ['NUL character', { ...fullBody(version), fullName: 'Ada\u0000Lovelace' }],
      ['wrong type', { ...fullBody(version), skills: 'not-an-array' }],
      ['invalid email', { ...fullBody(version), contactEmail: 'not-an-email' }],
    ];

    for (const [name, payload] of cases) {
      const response = await put(session.cookie, session.csrfToken, payload);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect({ name, status: response.statusCode }).toEqual({ name, status: 400 });
      expect({ name, code: body.error.code }).toEqual({ name, code: 'VALIDATION_ERROR' });
      expect({ name, hasDetails: (body.error.details?.length ?? 0) > 0 }).toEqual({
        name,
        hasDetails: true,
      });
    }
  });

  it('isolates profiles by session user', async () => {
    const alice = await sessionFor('alice.profile@gmail.com');
    const bob = await sessionFor('bob.profile@gmail.com');
    const aliceBody = {
      ...fullBody(0),
      fullName: 'Alice Profile',
      education: [{ level: 'BACHELOR', institute: 'Alice University' }],
      experience: [{ company: 'Alice Engines', role: 'Engineer' }],
      projects: [{ name: 'Alice Project' }],
      skills: ['Alice skill'],
      languages: [],
      certifications: [],
      activities: [],
      publications: [],
    };
    const bobBody = {
      ...fullBody(0),
      fullName: 'Bob Profile',
      education: [{ level: 'MASTER', institute: 'Bob College' }],
      experience: [{ company: 'Bob Research', role: 'Analyst' }],
      projects: [{ name: 'Bob Project' }],
      skills: ['Bob skill'],
      languages: [],
      certifications: [],
      activities: [],
      publications: [],
    };
    const alicePut = await put(alice.cookie, alice.csrfToken, aliceBody);
    const bobPut = await put(bob.cookie, bob.csrfToken, bobBody);
    expect(alicePut.statusCode).toBe(200);
    expect(bobPut.statusCode).toBe(200);

    const aliceProfile = parseJson<ProfileBody>((await get(alice.cookie)).body);
    const bobProfile = parseJson<ProfileBody>((await get(bob.cookie)).body);
    const assertProfileContent = (
      profile: ProfileBody,
      expected: {
        name: string;
        institute: string;
        company: string;
        project: string;
        skill: string;
      },
    ) => {
      expect(profile.profile.fullName).toBe(expected.name);
      expect(profile.profile.education.map((entry) => entry.institute)).toEqual([
        expected.institute,
      ]);
      expect(profile.profile.experience.map((entry) => entry.company)).toEqual([expected.company]);
      expect(profile.profile.projects.map((entry) => entry.name)).toEqual([expected.project]);
      expect(profile.profile.skills).toEqual([expected.skill]);
    };
    assertProfileContent(aliceProfile, {
      name: 'Alice Profile',
      institute: 'Alice University',
      company: 'Alice Engines',
      project: 'Alice Project',
      skill: 'Alice skill',
    });
    assertProfileContent(bobProfile, {
      name: 'Bob Profile',
      institute: 'Bob College',
      company: 'Bob Research',
      project: 'Bob Project',
      skill: 'Bob skill',
    });

    const expectedCounts = (body: typeof aliceBody) => ({
      profiles: 1,
      education: body.education.length,
      experiences: body.experience.length,
      projects: body.projects.length,
      items: body.certifications.length + body.activities.length + body.publications.length,
      skills: body.skills.length,
      languages: body.languages.length,
    });
    const aliceCountsBefore = await counts(alice.user.id);
    const bobCountsBefore = await counts(bob.user.id);
    expect(aliceCountsBefore).toEqual(expectedCounts(aliceBody));
    expect(bobCountsBefore).toEqual(expectedCounts(bobBody));

    const readRows = async (userId: string) => {
      const [education, experiences, projects, skills] = await Promise.all([
        prisma.education.findMany({ where: { userId } }),
        prisma.experience.findMany({ where: { userId } }),
        prisma.project.findMany({ where: { userId } }),
        prisma.profileSkill.findMany({ where: { userId } }),
      ]);
      return { education, experiences, projects, skills };
    };
    const aliceRowsBefore = await readRows(alice.user.id);
    const bobRowsBefore = await readRows(bob.user.id);
    const aliceRowIds = {
      education: aliceRowsBefore.education.map(({ id }) => id),
      experiences: aliceRowsBefore.experiences.map(({ id }) => id),
      projects: aliceRowsBefore.projects.map(({ id }) => id),
      skills: aliceRowsBefore.skills.map(({ id }) => id),
    };
    expect(aliceRowsBefore.education.map(({ institute }) => institute)).toEqual([
      'Alice University',
    ]);
    expect(aliceRowsBefore.experiences.map(({ company }) => company)).toEqual(['Alice Engines']);
    expect(aliceRowsBefore.projects.map(({ name }) => name)).toEqual(['Alice Project']);
    expect(aliceRowsBefore.skills.map(({ name }) => name)).toEqual(['Alice skill']);
    expect(bobRowsBefore.education.map(({ institute }) => institute)).toEqual(['Bob College']);
    expect(bobRowsBefore.experiences.map(({ company }) => company)).toEqual(['Bob Research']);
    expect(bobRowsBefore.projects.map(({ name }) => name)).toEqual(['Bob Project']);
    expect(bobRowsBefore.skills.map(({ name }) => name)).toEqual(['Bob skill']);

    const aliceBeforeBobUpdate = aliceProfile;
    const aliceVersionBeforeBobUpdate = aliceProfile.version;
    const bobSecondBody = {
      ...bobBody,
      version: bobProfile.version,
      fullName: 'Bob Profile Updated',
    };
    const bobSecondPut = await put(bob.cookie, bob.csrfToken, bobSecondBody);
    expect(bobSecondPut.statusCode).toBe(200);
    expect(parseJson<ProfileBody>(bobSecondPut.body).profile.fullName).toBe('Bob Profile Updated');

    const aliceAfterBobUpdate = parseJson<ProfileBody>((await get(alice.cookie)).body);
    const aliceRowsAfterBobUpdate = await readRows(alice.user.id);
    expect(aliceAfterBobUpdate).toEqual(aliceBeforeBobUpdate);
    expect(aliceAfterBobUpdate.version).toBe(aliceVersionBeforeBobUpdate);
    expect(await counts(alice.user.id)).toEqual(aliceCountsBefore);
    expect(aliceRowsAfterBobUpdate).toEqual(aliceRowsBefore);
    expect({
      education: aliceRowsAfterBobUpdate.education.map(({ id }) => id),
      experiences: aliceRowsAfterBobUpdate.experiences.map(({ id }) => id),
      projects: aliceRowsAfterBobUpdate.projects.map(({ id }) => id),
      skills: aliceRowsAfterBobUpdate.skills.map(({ id }) => id),
    }).toEqual(aliceRowIds);

    const bobImpersonation = await put(bob.cookie, bob.csrfToken, {
      ...fullBody(parseJson<ProfileBody>(bobSecondPut.body).version),
      userId: alice.user.id,
      fullName: 'Attempted Alice overwrite',
    });
    expect(bobImpersonation.statusCode).toBe(400);
    expect(parseJson<ErrorEnvelope>(bobImpersonation.body).error.code).toBe('VALIDATION_ERROR');
    expect(parseJson<ProfileBody>((await get(alice.cookie)).body)).toEqual(aliceBeforeBobUpdate);
    expect(await counts(alice.user.id)).toEqual(aliceCountsBefore);
    expect(await readRows(alice.user.id)).toEqual(aliceRowsBefore);
  });

  it('cascades profile rows when the user is deleted', async () => {
    const session = await sessionFor();
    expect((await put(session.cookie, session.csrfToken, fullBody(0))).statusCode).toBe(200);
    expect((await counts(session.user.id)).profiles).toBe(1);

    await prisma.user.delete({ where: { id: session.user.id } });

    expect(await counts(session.user.id)).toEqual({
      profiles: 0,
      education: 0,
      experiences: 0,
      projects: 0,
      items: 0,
      skills: 0,
      languages: 0,
    });
  });

  it('writes no submitted profile text to logs', async () => {
    const session = await sessionFor();
    const calls: unknown[][] = [];
    const capture = (...args: unknown[]) => {
      calls.push(args);
    };
    for (const method of ['info', 'warn', 'error', 'fatal', 'debug', 'trace'] as const) {
      jest.spyOn(PinoLogger.prototype, method).mockImplementation(capture as never);
    }

    try {
      const secret = 'PRIVATE_PROFILE_TEXT_9f41';
      const response = await put(session.cookie, session.csrfToken, {
        ...fullBody(0),
        fullName: secret,
        summary: `${secret}_SUMMARY`,
        projects: [{ name: `${secret}_PROJECT`, description: `${secret}_DESCRIPTION` }],
      });
      expect(response.statusCode).toBe(200);

      // Force a logged failure whose request body also contains the secret.
      const conflictResponse = await put(session.cookie, session.csrfToken, {
        ...fullBody(0),
        fullName: `${secret}_STALE`,
      });
      expect(conflictResponse.statusCode).toBe(409);
    } finally {
      jest.restoreAllMocks();
    }

    expect(calls.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(calls);
    expect(serialized).not.toContain('PRIVATE_PROFILE_TEXT_9f41');
  });

  it('rejects bad rows that violate the database CHECK constraints', async () => {
    const session = await sessionFor();

    await expect(
      prisma.education.create({
        data: {
          userId: session.user.id,
          level: 'BACHELOR',
          passingYear: 1949,
          sortOrder: 0,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.experience.create({
        data: {
          userId: session.user.id,
          company: 'Bad dates',
          startMonth: new Date('2024-05-01T00:00:00.000Z'),
          endMonth: new Date('2024-04-01T00:00:00.000Z'),
          sortOrder: 0,
        },
      }),
    ).rejects.toThrow();
  });
});
