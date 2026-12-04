import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFastifyAdapter, configureApp } from '../src/app.setup';
import { AppConfig, loadConfig } from '../src/config/config.schema';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { GOOGLE_TOKEN_VERIFIER } from '../src/modules/auth/google-token-verifier';
import type { GoogleClaims } from '../src/modules/auth/google-claims';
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
    sub: 'google-sub-e2e',
    email: 'e2e.user@gmail.com',
    emailVerified: true,
    name: 'E2E User',
    picture: 'https://example.com/e2e-picture.png',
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

  if (typeof cookieHeader !== 'string') {
    return null;
  }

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
    if (value !== undefined) {
      process.env[key] = value;
    }
  }

  const moduleFixture = await Test.createTestingModule({
    imports: [AuthTestAppModule],
  })
    .overrideProvider(GOOGLE_TOKEN_VERIFIER)
    .useValue({
      verify: (): Promise<GoogleClaims> => {
        if (fake.shouldThrow) {
          return Promise.reject(new Error('Google token verification failed'));
        }
        if (fake.claims === null) {
          return Promise.reject(new Error('No Google claims were configured'));
        }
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

describe('Auth (e2e)', () => {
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

  async function signInWith(
    claims: Partial<GoogleClaims>,
    nonce?: string,
  ): Promise<{
    nonce: string;
    response: { statusCode: number; body: string; headers: Record<string, unknown> };
  }> {
    const nonceResponse = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
    const issuedNonce: string = nonce ?? parseJson<{ nonce: string }>(nonceResponse.body).nonce;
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

  describe('nonce', () => {
    it('returns a nonce for anonymous callers and marks the response no-store', async () => {
      const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });

      expect(response.statusCode).toBe(200);
      const body = parseJson<{ nonce: string }>(response.body);
      expect(typeof body.nonce).toBe('string');
      expect(body.nonce.length).toBeGreaterThanOrEqual(20);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('google sign-in', () => {
    it('creates a session for a valid Google credential', async () => {
      const { response } = await signInWith({});

      expect(response.statusCode).toBe(200);
      const body = parseJson<AuthSessionBody>(response.body);
      expect(body.user.email).toBe('e2e.user@gmail.com');
      expect(body.user.role).toBe('USER');
      expect(typeof body.csrfToken).toBe('string');
      expect(response.body).not.toContain('googleSub');
      expect(response.body).not.toContain('google-sub-e2e');

      const cookie = sessionCookieFrom(response);
      expect(cookie).toBeTruthy();
      const setCookie = response.headers['set-cookie'] as string | string[] | undefined;
      const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      expect(typeof cookieHeader).toBe('string');
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('SameSite=Lax');
      expect(cookieHeader).toContain('Path=/');
      expect(cookieHeader).not.toContain('Domain=');
      expect(cookieHeader).toContain('Max-Age=2592000');
      expect(cookieHeader).toContain(`ca_session=${cookie}`);
    });

    it('stores only the session token hash and the csrf token hash', async () => {
      const { response } = await signInWith({});

      expect(response.statusCode).toBe(200);
      const cookie = sessionCookieFrom(response);

      const sessions = await ctx.prisma.session.findMany({
        where: { user: { email: 'e2e.user@gmail.com' } },
      });

      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(sessions[0]?.csrfTokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(sessions[0]?.revokedAt).toBeNull();
      expect(cookie).toBeTruthy();
    });

    it('returns the generic sign-in failure and audits the reason for a rejected credential', async () => {
      ctx.fake.shouldThrow = true;

      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
        payload: { credential: 'fake-google-id-token' },
      });

      expect(response.statusCode).toBe(401);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.message).toBe('Sign-in failed');
      expect(body.error.requestId).toBeTruthy();

      const failures = await ctx.prisma.auditLog.findMany({
        where: { action: 'LOGIN_FAILED' },
      });
      const failure = failures[0];
      expect(failure?.reason).toBe('INVALID_CREDENTIAL');
      expect(failure?.userId).toBeNull();
    });

    it('returns the generic sign-in failure for a nonce that was not issued', async () => {
      const { response } = await signInWith({ nonce: 'not-issued-nonce' });

      expect(response.statusCode).toBe(401);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.message).toBe('Sign-in failed');
    });

    it('rejects a replayed nonce after a successful sign-in', async () => {
      const first = await signInWith({ sub: 'google-sub-replay', email: 'replay.user@gmail.com' });
      expect(first.response.statusCode).toBe(200);

      const second = await signInWith(
        { sub: 'google-sub-replay', email: 'replay.user@gmail.com' },
        first.nonce,
      );
      expect(second.response.statusCode).toBe(401);
    });

    it('rejects a suspended user with a generic forbidden response', async () => {
      await ctx.prisma.user.create({
        data: {
          googleSub: 'google-sub-suspended',
          email: 'suspended.user@gmail.com',
          name: 'Suspended User',
          status: 'SUSPENDED',
        },
      });

      const { response } = await signInWith({
        sub: 'google-sub-suspended',
        email: 'suspended.user@gmail.com',
      });

      expect(response.statusCode).toBe(403);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
    });

    it('rejects an email that is already linked to another Google sub', async () => {
      await ctx.prisma.user.create({
        data: {
          googleSub: 'google-sub-linked-owner',
          email: 'conflict.user@gmail.com',
          name: 'Linked Owner',
        },
      });

      const { response } = await signInWith({
        sub: 'google-sub-conflict-attacker',
        email: 'conflict.user@gmail.com',
      });

      expect(response.statusCode).toBe(401);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');

      const conflicts = await ctx.prisma.auditLog.findMany({
        where: { action: 'ACCOUNT_CONFLICT' },
      });
      expect(conflicts).toHaveLength(1);
    });
  });

  describe('session handling', () => {
    it('returns the session user for a valid session and rejects anonymous access', async () => {
      const { response } = await signInWith({
        sub: 'google-sub-session',
        email: 'session.user@gmail.com',
      });
      expect(response.statusCode).toBe(200);
      const cookie = sessionCookieFrom(response);
      const sessionBody = parseJson<AuthSessionBody>(response.body);
      expect(cookie).toBeTruthy();

      const me = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: cookie ? { cookie: `ca_session=${cookie}` } : undefined,
      });

      expect(me.statusCode).toBe(200);
      const meBody = parseJson<AuthSessionBody>(me.body);
      expect(meBody.user.email).toBe('session.user@gmail.com');
      expect(meBody.csrfToken).toBe(sessionBody.csrfToken);

      const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
      expect(anonymous.statusCode).toBe(401);
      const anonymousBody = parseJson<ErrorEnvelope>(anonymous.body);
      expect(anonymousBody.error.code).toBe('UNAUTHORIZED');
      expect(anonymousBody.error.message).toBe('Unauthorized');
    });

    it('rejects a tampered session cookie', async () => {
      const { response } = await signInWith({
        sub: 'google-sub-tamper',
        email: 'tamper.user@gmail.com',
      });
      const cookie = sessionCookieFrom(response);
      expect(cookie).toBeTruthy();

      const me = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: 'ca_session=tampered-value' },
      });

      expect(me.statusCode).toBe(401);
    });
  });

  describe('logout', () => {
    it('requires a matching CSRF token and revokes the session', async () => {
      const { response } = await signInWith({
        sub: 'google-sub-logout',
        email: 'logout.user@gmail.com',
      });
      expect(response.statusCode).toBe(200);
      const cookie = sessionCookieFrom(response);
      const sessionBody = parseJson<AuthSessionBody>(response.body);
      expect(cookie).toBeTruthy();

      const missingCsrf = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          origin: ctx.config.webOrigin,
          cookie: `ca_session=${cookie}`,
          'content-type': 'application/json',
        },
        payload: {},
      });
      expect(missingCsrf.statusCode).toBe(403);
      const missingCsrfBody = parseJson<ErrorEnvelope>(missingCsrf.body);
      expect(missingCsrfBody.error.code).toBe('FORBIDDEN');

      const wrongCsrf = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          origin: ctx.config.webOrigin,
          cookie: `ca_session=${cookie}`,
          'content-type': 'application/json',
          'x-csrf-token': 'wrong-token',
        },
        payload: {},
      });
      expect(wrongCsrf.statusCode).toBe(403);

      const logout = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          origin: ctx.config.webOrigin,
          cookie: `ca_session=${cookie}`,
          'x-csrf-token': sessionBody.csrfToken,
        },
      });

      expect(logout.statusCode).toBe(204);

      const me = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: `ca_session=${cookie}` },
      });
      expect(me.statusCode).toBe(401);
    });
  });

  describe('authorization', () => {
    it('defaults protected routes to deny, allows public routes and enforces roles', async () => {
      const publicRoute = await ctx.app.inject({ method: 'GET', url: '/api/v1/test/auth-public' });
      expect(publicRoute.statusCode).toBe(200);

      const protectedRoute = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/test/auth-protected',
      });
      expect(protectedRoute.statusCode).toBe(401);

      const adminRoute = await ctx.app.inject({ method: 'GET', url: '/api/v1/test/auth-admin' });
      expect(adminRoute.statusCode).toBe(401);
    });

    it('allows only roles listed on the route, using the role stored in the database', async () => {
      const userSignIn = await signInWith({
        sub: 'google-sub-role-user',
        email: 'role.user@gmail.com',
      });
      expect(userSignIn.response.statusCode).toBe(200);
      const userCookie = sessionCookieFrom(userSignIn.response);

      const adminSignIn = await signInWith({
        sub: 'google-sub-role-admin',
        email: 'role.admin@gmail.com',
      });
      expect(adminSignIn.response.statusCode).toBe(200);
      const adminCookie = sessionCookieFrom(adminSignIn.response);

      await ctx.prisma.user.update({
        where: { email: 'role.admin@gmail.com' },
        data: { role: 'ADMIN' },
      });

      const call = (path: string, cookie: string | null) =>
        ctx.app.inject({
          method: 'GET',
          url: path,
          headers: cookie === null ? undefined : { cookie: `ca_session=${cookie}` },
        });

      expect((await call('/api/v1/test/auth-admin', userCookie)).statusCode).toBe(403);
      expect((await call('/api/v1/test/auth-admin', adminCookie)).statusCode).toBe(200);
      expect((await call('/api/v1/test/auth-user', userCookie)).statusCode).toBe(200);
      expect((await call('/api/v1/test/auth-user', adminCookie)).statusCode).toBe(403);
      expect((await call('/api/v1/test/auth-both', userCookie)).statusCode).toBe(200);
      expect((await call('/api/v1/test/auth-both', adminCookie)).statusCode).toBe(200);
    });
  });

  describe('origin guard', () => {
    it('rejects state-changing auth requests from a foreign origin', async () => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        payload: { credential: 'fake-google-id-token' },
      });

      expect(response.statusCode).toBe(403);
      const body = parseJson<ErrorEnvelope>(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('request validation', () => {
    it('rejects an empty credential and unknown fields', async () => {
      const empty = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
        payload: { credential: '' },
      });
      expect(empty.statusCode).toBe(400);
      const emptyBody = parseJson<ErrorEnvelope>(empty.body);
      expect(emptyBody.error.code).toBe('VALIDATION_ERROR');

      const unknown = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
        payload: { credential: 'fake-google-id-token', role: 'ADMIN' },
      });
      expect(unknown.statusCode).toBe(400);
      const unknownBody = parseJson<ErrorEnvelope>(unknown.body);
      expect(unknownBody.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('cache-control', () => {
    it('sets no-store on every auth response including errors and 204', async () => {
      const nonce = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
      expect(nonce.statusCode).toBe(200);
      expect(nonce.headers['cache-control']).toBe('no-store');

      const signIn = await signInWith({
        sub: 'google-sub-cache',
        email: 'cache.user@gmail.com',
      });
      expect(signIn.response.statusCode).toBe(200);
      expect(signIn.response.headers['cache-control']).toBe('no-store');

      const anonymousMe = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
      expect(anonymousMe.statusCode).toBe(401);
      expect(anonymousMe.headers['cache-control']).toBe('no-store');

      ctx.fake.shouldThrow = true;
      const failedGoogle = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        headers: { origin: ctx.config.webOrigin, 'content-type': 'application/json' },
        payload: { credential: 'bad-credential' },
      });
      ctx.fake.shouldThrow = false;
      expect(failedGoogle.statusCode).toBe(401);
      expect(failedGoogle.headers['cache-control']).toBe('no-store');

      const cookie = sessionCookieFrom(signIn.response);
      const csrfToken = parseJson<AuthSessionBody>(signIn.response.body).csrfToken;
      const logout = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          origin: ctx.config.webOrigin,
          cookie: `ca_session=${cookie}`,
          'x-csrf-token': csrfToken,
        },
      });
      expect(logout.statusCode).toBe(204);
      expect(logout.headers['cache-control']).toBe('no-store');
    });
  });
});

describe('Auth rate limit (e2e)', () => {
  let rateCtx: AuthAppContext;

  beforeAll(async () => {
    rateCtx = await createAuthApp({ AUTH_RATE_LIMIT_MAX: '2' });
  });

  afterAll(async () => {
    await rateCtx.app.close();
  });

  it('returns a 429 envelope once the auth rate limit is exceeded', async () => {
    const first = await rateCtx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
    const second = await rateCtx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });
    const third = await rateCtx.app.inject({ method: 'GET', url: '/api/v1/auth/nonce' });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(third.statusCode).toBe(429);

    const body = parseJson<ErrorEnvelope>(third.body);
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(body.error.message).toBe('Too many requests');
  });
});
