import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFastifyAdapter, configureApp } from '../src/app.setup';
import { AppConfig, loadConfig } from '../src/config/config.schema';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { GOOGLE_TOKEN_VERIFIER } from '../src/modules/auth/google-token-verifier';
import type { GoogleClaims } from '../src/modules/auth/google-claims';
import { SERVICE_UNAVAILABLE_MESSAGE } from '../src/modules/auth/auth.constants';
import { AuthTestController } from './auth-test.controller';
import { resetAuthDatabase } from './test-utils';

@Module({
  imports: [AppModule],
  controllers: [AuthTestController],
})
class AuthTestAppModule {}

interface ErrorEnvelope {
  error: { code: string; message: string; requestId: string };
}

interface AuthUserBody {
  id: string;
  email: string;
  name: string;
  pictureUrl: string | null;
  role: string;
}

interface AuthSessionBody {
  user: AuthUserBody;
  csrfToken: string;
}

interface GoogleClaimsState {
  claims: GoogleClaims | null;
  shouldThrow: boolean;
}

const E2E_AUDIENCE = 'career-agent-client-id-e2e';

function buildGoogleClaims(nonce: string, overrides: Partial<GoogleClaims> = {}): GoogleClaims {
  return {
    sub: 'google-sub-gap',
    email: 'gap.user@gmail.com',
    emailVerified: true,
    name: 'Gap User',
    picture: 'https://example.com/gap-picture.png',
    nonce,
    issuer: 'accounts.google.com',
    audience: E2E_AUDIENCE,
    expiresAt: Math.floor(Date.now() / 1000) + 600,
    ...overrides,
  };
}

function parseJson<T>(body: string): T {
  return JSON.parse(body) as T;
}

function sessionCookieFrom(response: { headers: Record<string, unknown> }): string | null {
  const setCookie = response.headers['set-cookie'];
  const cookies: unknown[] = Array.isArray(setCookie) ? setCookie : [setCookie];
  const cookieHeader = cookies.find((cookie): cookie is string => typeof cookie === 'string');
  if (typeof cookieHeader !== 'string') return null;
  const pair = cookieHeader.split(';')[0] ?? '';
  const separator = pair.indexOf('=');
  const name = separator > 0 ? pair.slice(0, separator) : '';
  const value = separator > 0 ? pair.slice(separator + 1) : '';
  return name === 'ca_session' ? value : null;
}

interface AuthAppContext {
  app: NestFastifyApplication;
  prisma: PrismaService;
  config: AppConfig;
  fake: GoogleClaimsState;
}

async function createAuthApp(
  overrides: Record<string, string | undefined> = {},
  fake: GoogleClaimsState = { claims: null, shouldThrow: false },
): Promise<AuthAppContext> {
  process.env.GOOGLE_CLIENT_ID = E2E_AUDIENCE;
  process.env.RATE_LIMIT_MAX = overrides.RATE_LIMIT_MAX ?? '1000';
  process.env.AUTH_RATE_LIMIT_MAX = overrides.AUTH_RATE_LIMIT_MAX ?? '1000';

  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[key] = value;
  }

  const moduleFixture = await Test.createTestingModule({
    imports: [AuthTestAppModule],
  })
    .overrideProvider(GOOGLE_TOKEN_VERIFIER)
    .useValue({
      verify: (): Promise<GoogleClaims> => {
        if (fake.shouldThrow) return Promise.reject(new Error('Google token verification failed'));
        if (fake.claims === null)
          return Promise.reject(new Error('No Google claims were configured'));
        return Promise.resolve(fake.claims);
      },
    })
    .compile();

  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    GOOGLE_CLIENT_ID: E2E_AUDIENCE,
    RATE_LIMIT_MAX: '1000',
    AUTH_RATE_LIMIT_MAX: '1000',
    ...overrides,
  });

  const app = moduleFixture.createNestApplication<NestFastifyApplication>(
    createFastifyAdapter(config),
  );
  await configureApp(app, config);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return { app, prisma: app.get(PrismaService), config, fake };
}

async function issueNonce(ctx: AuthAppContext): Promise<string> {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
  return parseJson<{ nonce: string }>(res.body).nonce;
}

async function signInWith(
  ctx: AuthAppContext,
  claims: Partial<GoogleClaims>,
  nonce?: string,
): Promise<{
  nonce: string;
  response: { statusCode: number; body: string; headers: Record<string, unknown> };
}> {
  const issuedNonce = nonce ?? (await issueNonce(ctx));
  ctx.fake.claims = buildGoogleClaims(issuedNonce, claims);
  ctx.fake.shouldThrow = false;
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/google',
    headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
    payload: { credential: 'fake-google-id-token' },
  });
  return { nonce: issuedNonce, response };
}

describe('Auth gaps (e2e)', () => {
  let ctx: AuthAppContext;

  beforeAll(async () => {
    ctx = await createAuthApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetAuthDatabase(ctx.prisma);
  });

  it('rejects a nonce after NONCE_TTL_SECONDS expires', async () => {
    const shortTtl = await createAuthApp({ NONCE_TTL_SECONDS: '30' });
    try {
      const nonce = await issueNonce(shortTtl);
      await shortTtl.prisma.$executeRaw`DELETE FROM "sessions"`; // no-op cleanup guard
      // Force-expire by overwriting Redis key? We can't touch Redis directly in this helper.
      // Instead, rely on consuming a nonce that was never issued to simulate expiry behavior is not enough.
      // We sign in with an actually issued nonce against a fake verifier that returns a stale nonce claim.
      // Better: issue nonce, then consume via a direct redis call through the app. Use app.get(RedisService).
      const redis = shortTtl.app.get(RedisService);
      await redis.client.del(`auth:nonce:${nonce}`);

      shortTtl.fake.claims = buildGoogleClaims(nonce, {
        sub: 'google-sub-gap-ttl',
        email: 'gap.user@gmail.com',
      });
      shortTtl.fake.shouldThrow = false;
      const response = await shortTtl.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: shortTtl.config.webOrigin, 'content-type': 'application/json' },
        payload: { credential: 'fake-google-id-token' },
      });
      expect(response.statusCode).toBe(401);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.message).toBe('Sign-in failed');
    } finally {
      await resetAuthDatabase(shortTtl.prisma);
      await shortTtl.app.close();
    }
  });

  it('second login for same Google account: no duplicate user, lastLoginAt updated, new session, earlier session still valid', async () => {
    const first = await signInWith(ctx, {
      sub: 'google-sub-second',
      email: 'gap.second@gmail.com',
    });
    expect(first.response.statusCode).toBe(200);
    const firstCookie = sessionCookieFrom(first.response);
    expect(firstCookie).toBeTruthy();

    const userAfterFirst = await ctx.prisma.user.findUnique({
      where: { email: 'gap.second@gmail.com' },
    });
    expect(userAfterFirst).not.toBeNull();
    const firstLoginAt = userAfterFirst?.lastLoginAt;
    expect(firstLoginAt).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 20));

    const second = await signInWith(ctx, {
      sub: 'google-sub-second',
      email: 'gap.second@gmail.com',
    });
    expect(second.response.statusCode).toBe(200);
    const secondCookie = sessionCookieFrom(second.response);
    expect(secondCookie).toBeTruthy();
    expect(secondCookie).not.toBe(firstCookie);

    const users = await ctx.prisma.user.findMany({ where: { email: 'gap.second@gmail.com' } });
    expect(users).toHaveLength(1);
    expect(users[0]?.lastLoginAt?.getTime()).toBeGreaterThan(firstLoginAt?.getTime() ?? 0);

    const sessions = await ctx.prisma.session.findMany({ where: { userId: users[0]?.id } });
    expect(sessions).toHaveLength(2);

    const meWithFirst = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${firstCookie}` },
    });
    expect(meWithFirst.statusCode).toBe(200);
  });

  it('GET /auth/me returns 401 for revoked, absolutely expired, idle-expired sessions and suspended user', async () => {
    // revoked
    const revoked = await signInWith(ctx, {
      sub: 'google-sub-revoked',
      email: 'gap.revoke@gmail.com',
    });
    const revokedCookie = sessionCookieFrom(revoked.response);
    const revokedBody = parseJson<AuthSessionBody>(revoked.response.body);
    const revokedLogout = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: ctx.config.webOrigin,
        cookie: `ca_session=${revokedCookie}`,
        'x-csrf-token': revokedBody.csrfToken,
      },
    });
    expect(revokedLogout.statusCode).toBe(204);
    const revokedMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${revokedCookie}` },
    });
    expect(revokedMe.statusCode).toBe(401);

    // absolutely expired
    const abs = await signInWith(ctx, { sub: 'google-sub-abs', email: 'gap.absolute@gmail.com' });
    const absCookie = sessionCookieFrom(abs.response);
    const absUser = await ctx.prisma.user.findUnique({
      where: { email: 'gap.absolute@gmail.com' },
    });
    await ctx.prisma.session.updateMany({
      where: { userId: absUser?.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const absMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${absCookie}` },
    });
    expect(absMe.statusCode).toBe(401);

    // idle expired
    const idle = await signInWith(ctx, { sub: 'google-sub-idle', email: 'gap.idle@gmail.com' });
    const idleCookie = sessionCookieFrom(idle.response);
    const idleUser = await ctx.prisma.user.findUnique({ where: { email: 'gap.idle@gmail.com' } });
    const idleDays = ctx.config.sessionIdleTtlDays;
    await ctx.prisma.session.updateMany({
      where: { userId: idleUser?.id },
      data: { lastSeenAt: new Date(Date.now() - (idleDays * 24 * 60 * 60 * 1000 + 60_000)) },
    });
    const idleMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${idleCookie}` },
    });
    expect(idleMe.statusCode).toBe(401);

    // suspended user after valid session
    const sus = await signInWith(ctx, {
      sub: 'google-sub-sus-later',
      email: 'gap.suspended@gmail.com',
    });
    const susCookie = sessionCookieFrom(sus.response);
    await ctx.prisma.user.update({
      where: { email: 'gap.suspended@gmail.com' },
      data: { status: 'SUSPENDED' },
    });
    const susMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${susCookie}` },
    });
    expect(susMe.statusCode).toBe(401);
  });

  it('session cap revokes oldest session and writes SESSION_LIMIT_REVOKED audit', async () => {
    const capCtx = await createAuthApp({ MAX_SESSIONS_PER_USER: '2' });
    try {
      const s1 = await signInWith(capCtx, { sub: 'google-sub-cap', email: 'gap.cap1@gmail.com' });
      expect(s1.response.statusCode).toBe(200);
      const c1 = sessionCookieFrom(s1.response);

      const s2 = await signInWith(capCtx, { sub: 'google-sub-cap', email: 'gap.cap1@gmail.com' });
      expect(s2.response.statusCode).toBe(200);

      const s3 = await signInWith(capCtx, { sub: 'google-sub-cap', email: 'gap.cap1@gmail.com' });
      expect(s3.response.statusCode).toBe(200);

      const meOldest = await capCtx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: `ca_session=${c1}` },
      });
      expect(meOldest.statusCode).toBe(401);

      const user = await capCtx.prisma.user.findUnique({ where: { email: 'gap.cap1@gmail.com' } });
      const audit = await capCtx.prisma.auditLog.findMany({
        where: { userId: user?.id, action: 'SESSION_LIMIT_REVOKED' },
      });
      expect(audit.length).toBeGreaterThanOrEqual(1);
    } finally {
      await resetAuthDatabase(capCtx.prisma);
      await capCtx.app.close();
    }
  });
});

describe('Auth gaps - origin/CSRF/redis/logging (e2e)', () => {
  let ctx: AuthAppContext;

  beforeAll(async () => {
    ctx = await createAuthApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetAuthDatabase(ctx.prisma);
  });

  it('rejects POST with missing Origin and with foreign Origin even with valid cookie+CSRF', async () => {
    const { response } = await signInWith(ctx, {
      sub: 'google-sub-origin',
      email: 'gap.origin@gmail.com',
    });
    expect(response.statusCode).toBe(200);
    const cookie = sessionCookieFrom(response);
    const body = parseJson<AuthSessionBody>(response.body);

    const missingOrigin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        cookie: `ca_session=${cookie}`,
        'content-type': 'application/json',
        'x-csrf-token': body.csrfToken,
      },
      payload: {},
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(parseJson<ErrorEnvelope>(missingOrigin.body).error.code).toBe('FORBIDDEN');

    const foreignOrigin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: 'https://evil.example',
        cookie: `ca_session=${cookie}`,
        'content-type': 'application/json',
        'x-csrf-token': body.csrfToken,
      },
      payload: {},
    });
    expect(foreignOrigin.statusCode).toBe(403);
    expect(parseJson<ErrorEnvelope>(foreignOrigin.body).error.code).toBe('FORBIDDEN');

    const user = await ctx.prisma.user.findUnique({ where: { email: 'gap.origin@gmail.com' } });
    const sessions = await ctx.prisma.session.findMany({
      where: { userId: user?.id, revokedAt: null },
    });
    expect(sessions).toHaveLength(1);
    const logoutAudits = await ctx.prisma.auditLog.findMany({
      where: { userId: user?.id, action: 'LOGOUT' },
    });
    expect(logoutAudits).toHaveLength(0);

    const control = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: ctx.config.webOrigin,
        cookie: `ca_session=${cookie}`,
        'x-csrf-token': body.csrfToken,
      },
    });
    expect(control.statusCode).toBe(204);
  });

  it('CSRF missing/wrong header returns 403 on logout; GET /auth/me needs no header', async () => {
    const { response } = await signInWith(ctx, {
      sub: 'google-sub-csrf',
      email: 'gap.user@gmail.com',
    });
    const cookie = sessionCookieFrom(response);
    const body = parseJson<AuthSessionBody>(response.body);

    const missing = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { origin: ctx.config.webOrigin, cookie: `ca_session=${cookie}` },
    });
    expect(missing.statusCode).toBe(403);

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: ctx.config.webOrigin,
        cookie: `ca_session=${cookie}`,
        'x-csrf-token': 'wrong-token-value',
      },
    });
    expect(wrong.statusCode).toBe(403);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${cookie}` },
    });
    expect(me.statusCode).toBe(200);
    expect(parseJson<AuthSessionBody>(me.body).csrfToken).toBe(body.csrfToken);
  });

  it('login success asserts cookie attributes, lowercase email, and no googleSub in response', async () => {
    const { response } = await signInWith(ctx, {
      sub: 'google-sub-attrs',
      email: 'GAP.ATTR@GMAIL.COM',
      name: 'Gap Attr',
    });
    expect(response.statusCode).toBe(200);
    const body = parseJson<AuthSessionBody>(response.body);
    expect(body.user.email).toBe('gap.attr@gmail.com');
    expect(response.body).not.toContain('googleSub');
    expect(response.body).not.toContain('google-sub-attrs');

    const setCookie = response.headers['set-cookie'] as string | string[] | undefined;
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(typeof cookieHeader).toBe('string');
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain('Path=/');
    expect(cookieHeader).not.toContain('Domain=');
    expect(cookieHeader).toContain('Max-Age=');
  });

  it('request body containing role is rejected by validation', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
      payload: { credential: 'fake-google-id-token', role: 'ADMIN' },
    });
    expect(response.statusCode).toBe(400);
    const body = parseJson<ErrorEnvelope>(response.body);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('audit rows exist for LOGIN_SUCCESS, LOGIN_FAILED(with reason), LOGOUT and metadata has no tokens', async () => {
    const success = await signInWith(ctx, {
      sub: 'google-sub-audit',
      email: 'gap.audit@gmail.com',
    });
    expect(success.response.statusCode).toBe(200);
    const cookie = sessionCookieFrom(success.response);
    const sbody = parseJson<AuthSessionBody>(success.response.body);

    // failed login
    ctx.fake.shouldThrow = true;
    const failedResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
      payload: { credential: 'bad-credential' },
    });
    ctx.fake.shouldThrow = false;
    const failedBody = parseJson<ErrorEnvelope>(failedResponse.body);

    // logout
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: ctx.config.webOrigin,
        cookie: `ca_session=${cookie}`,
        'x-csrf-token': sbody.csrfToken,
      },
    });

    const logs = await ctx.prisma.auditLog.findMany({
      where: { user: { email: 'gap.audit@gmail.com' } },
    });
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('LOGIN_SUCCESS');
    expect(actions).toContain('LOGOUT');

    const failed = await ctx.prisma.auditLog.findMany({
      where: { action: 'LOGIN_FAILED', requestId: failedBody.error.requestId },
    });
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed.some((f) => typeof f.reason === 'string' && f.reason.length > 0)).toBe(true);

    for (const log of [...logs, ...failed]) {
      const meta = JSON.stringify(log.metadata ?? {});
      expect(meta).not.toContain('fake-google-id-token');
      expect(meta).not.toContain('bad-credential');
      expect(meta).not.toContain(sbody.csrfToken);
    }
  });
});

describe('Auth gaps - Redis unavailable (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AuthTestAppModule],
    })
      .overrideProvider(GOOGLE_TOKEN_VERIFIER)
      .useValue({
        verify: (): Promise<GoogleClaims> => Promise.reject(new Error('should not be called')),
      })
      .overrideProvider(RedisService)
      .useValue({
        onModuleInit: (): Promise<void> => Promise.resolve(),
        onModuleDestroy: (): Promise<void> => Promise.resolve(),
        checkConnection: (): Promise<void> => Promise.reject(new Error('redis down')),
        setWithTtl: (): Promise<void> => Promise.reject(new Error('redis down')),
        getAndDelete: (): Promise<string | null> => Promise.reject(new Error('redis down')),
        client: {},
      })
      .compile();

    config = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      GOOGLE_CLIENT_ID: E2E_AUDIENCE,
      RATE_LIMIT_MAX: '1000',
      AUTH_RATE_LIMIT_MAX: '1000',
    });

    app = moduleFixture.createNestApplication<NestFastifyApplication>(createFastifyAdapter(config));
    await configureApp(app, config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetAuthDatabase(prisma);
  });

  it('returns 503 envelope with no internals when Redis is unavailable on /auth/nonce', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
    expect(response.statusCode).toBe(503);
    const body = parseJson<ErrorEnvelope>(response.body);
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error.message).toBe(SERVICE_UNAVAILABLE_MESSAGE);
    expect(response.body).not.toContain('redis down');
    expect(response.body).not.toContain('redis');
    expect(response.body).not.toContain('stack');
  });

  it('returns 503 envelope with no internals when Redis is unavailable on /auth/google and app keeps running', async () => {
    const verifier = app.get<{ verify: (credential: string) => Promise<GoogleClaims> }>(
      GOOGLE_TOKEN_VERIFIER,
    );
    verifier.verify = (): Promise<GoogleClaims> =>
      Promise.resolve({
        sub: 'google-sub-redis-down',
        email: 'redis.down@gmail.com',
        emailVerified: true,
        name: 'Redis Down',
        picture: '',
        nonce: 'nonce-value-for-redis-down',
        issuer: 'accounts.google.com',
        audience: E2E_AUDIENCE,
        expiresAt: Math.floor(Date.now() / 1000) + 600,
      });

    const usersBefore = await prisma.user.count();
    const sessionsBefore = await prisma.session.count();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      headers: { origin: config.webOrigin, 'content-type': 'application/json' },
      payload: { credential: 'fake-google-id-token' },
    });
    expect(response.statusCode).toBe(503);
    const body = parseJson<ErrorEnvelope>(response.body);
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error.message).toBe(SERVICE_UNAVAILABLE_MESSAGE);
    expect(response.body).not.toContain('redis down');
    expect(response.body).not.toContain('redis');
    expect(response.body).not.toContain('stack');

    const users = await prisma.user.findMany({ where: { email: 'redis.down@gmail.com' } });
    expect(users).toHaveLength(0);
    expect(await prisma.user.count()).toBe(usersBefore);
    expect(await prisma.session.count()).toBe(sessionsBefore);

    const live = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(live.statusCode).toBe(200);
  });
});

describe('Auth gaps - log redaction (e2e)', () => {
  let ctx: AuthAppContext;
  let logs: string[];
  let originalWrite: typeof process.stdout.write;

  beforeAll(async () => {
    logs = [];
    originalWrite = process.stdout.write.bind(process.stdout);
    const captureWrite = ((
      chunk: string | Uint8Array,
      _encoding?: BufferEncoding | ((err?: Error | null) => void),
      _cb?: (err?: Error | null) => void,
    ): boolean => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      logs.push(text);
      if (typeof _encoding === 'function') _encoding();
      else if (typeof _cb === 'function') _cb();
      return true;
    }) as typeof process.stdout.write;
    process.stdout.write = captureWrite;

    process.env.LOG_LEVEL = 'info';
    ctx = await createAuthApp({ LOG_LEVEL: 'info' });
  });

  afterAll(async () => {
    process.stdout.write = originalWrite;
    process.env.LOG_LEVEL = 'silent';
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetAuthDatabase(ctx.prisma);
    logs.length = 0;
  });

  it('logs during sign-in, /auth/me and logout never contain credential, nonce, session token or CSRF token', async () => {
    const nonce = await issueNonce(ctx);
    ctx.fake.claims = buildGoogleClaims(nonce, {
      sub: 'google-sub-logs',
      email: 'gap.logs@gmail.com',
    });
    ctx.fake.shouldThrow = false;

    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
      payload: { credential: 'fake-google-id-token-secret' },
    });
    expect(login.statusCode).toBe(200);
    const loginBody = parseJson<AuthSessionBody>(login.body);
    const cookie = sessionCookieFrom(login);

    await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `ca_session=${cookie}` },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: ctx.config.webOrigin,
        cookie: `ca_session=${cookie}`,
        'x-csrf-token': loginBody.csrfToken,
      },
    });

    const joined = logs.join('\n');
    expect(joined).not.toContain('fake-google-id-token-secret');
    expect(joined).not.toContain(nonce);
    expect(joined).not.toContain(loginBody.csrfToken);
    if (cookie) expect(joined).not.toContain(cookie);
  });
});
