import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisService } from '../src/redis/redis.service';
import { createTestApp } from './test-utils';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
    requestId: string;
  };
}

interface LiveHealthBody {
  status: string;
  uptimeSeconds: number;
}

interface ReadyHealthBody {
  status: string;
  checks: Record<string, unknown>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseJson<T>(body: string): T {
  return JSON.parse(body) as T;
}

describe('Core application (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp({ RATE_LIMIT_MAX: '1000' }));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('health', () => {
    it('GET /api/v1/health/live returns 200', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
      const body = parseJson<LiveHealthBody>(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.status).toBe('ok');
      expect(typeof body.uptimeSeconds).toBe('number');
      expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    });

    it('GET /api/v1/health/ready returns 200 with real dependency checks', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
      const body = parseJson<ReadyHealthBody>(response.body);

      expect(response.statusCode).toBe(200);
      expect(body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
    });

    it('keeps the request id and returns no dependency internals on readiness', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/ready',
        headers: { 'x-request-id': 'ready-check-123' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['x-request-id']).toBe('ready-check-123');
      expect(response.body).not.toContain('postgresql://');
      expect(response.body).not.toContain('redis://');
      expect(response.body).not.toContain('password');
      expect(response.body).not.toContain('stack');
    });
  });

  describe('routing', () => {
    it('returns a 404 envelope for an unversioned route', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/health/live' });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(404);
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.requestId).toMatch(UUID_PATTERN);
    });

    it('returns a 404 envelope with a request id for an unknown route', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/nope' });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(404);
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.message).toBe('Not found');
      expect(body.error.requestId).toMatch(UUID_PATTERN);
      expect(response.headers['x-request-id']).toBe(body.error.requestId);
    });
  });

  describe('request ids', () => {
    it('echoes a valid incoming X-Request-Id', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { 'x-request-id': 'test-request-123' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['x-request-id']).toBe('test-request-123');
    });

    it('replaces an invalid incoming X-Request-Id with a UUID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { 'x-request-id': 'short' },
      });

      expect(response.headers['x-request-id']).toMatch(UUID_PATTERN);
      expect(response.headers['x-request-id']).not.toBe('short');
    });

    it('uses the incoming request id in error envelopes', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/nope',
        headers: { 'x-request-id': 'error-request-123' },
      });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(body.error.requestId).toBe('error-request-123');
      expect(response.headers['x-request-id']).toBe('error-request-123');
    });
  });

  describe('security headers', () => {
    it('serves Helmet headers', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/health/live' });

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBeDefined();
      expect(response.headers['content-security-policy']).toBeDefined();
    });
  });

  describe('CORS', () => {
    it('allows the configured origin with credentials', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { origin: 'http://localhost:5173' },
      });

      expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    });

    it('does not add CORS headers for another origin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { origin: 'https://evil.example' },
      });

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('answers a preflight request for the configured origin', async () => {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/test/ping',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'content-type',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(response.headers['access-control-allow-methods']).toContain('GET');
    });
  });

  describe('validation', () => {
    it('returns VALIDATION_ERROR with field details for invalid input', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/test/validate',
        headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
        payload: { name: '', age: 0, extra: true },
      });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(400);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toBe('Request validation failed');
      expect(body.error.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'name' }),
          expect.objectContaining({ field: 'age' }),
          expect.objectContaining({ field: 'extra' }),
        ]),
      );
      expect(body.error.requestId).toMatch(UUID_PATTERN);
    });

    it('rejects unknown fields via the whitelist', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/test/validate',
        headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
        payload: { name: 'Ada', age: 30, extra: true },
      });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(400);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'extra' })]),
      );
    });

    it('returns a BAD_REQUEST envelope for malformed JSON', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/test/validate',
        headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
        payload: '{"name":',
      });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(400);
      expect(body.error.code).toBe('BAD_REQUEST');
      expect(body.error.requestId).toMatch(UUID_PATTERN);
    });
  });

  describe('unexpected errors', () => {
    it('returns a generic INTERNAL_ERROR without internals', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/test/boom' });
      const body = parseJson<ErrorEnvelope>(response.body);

      expect(response.statusCode).toBe(500);
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.message).toBe('Internal server error');
      expect(response.body).not.toContain('secret');
      expect(response.body).not.toContain('/private/path');
      expect(response.body).not.toContain('stack');
      expect(body.error.requestId).toMatch(UUID_PATTERN);
    });
  });

  describe('OpenAPI docs', () => {
    it('serves Swagger UI at /api/docs', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/docs' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
    });

    it('serves the OpenAPI document with health routes and the error envelope', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/docs-json' });
      const document = parseJson<{
        openapi: string;
        paths: Record<string, unknown>;
        components?: { schemas?: Record<string, unknown> };
      }>(response.body);

      expect(response.statusCode).toBe(200);
      expect(document.openapi).toMatch(/^3\./);
      expect(document.paths['/api/v1/health/live']).toBeDefined();
      expect(document.paths['/api/v1/health/ready']).toBeDefined();
      expect(document.components?.schemas?.ErrorResponseDto).toBeDefined();
    });

    it('documents the session cookie scheme and CSRF header on logout', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/docs-json' });
      const document = parseJson<{
        components?: { securitySchemes?: Record<string, Record<string, unknown>> };
        paths: Record<
          string,
          {
            post?: {
              parameters?: Array<Record<string, unknown>>;
              security?: Array<Record<string, unknown>>;
            };
          }
        >;
      }>(response.body);

      expect(response.statusCode).toBe(200);
      expect(document.components?.securitySchemes?.sessionCookie).toMatchObject({
        type: 'apiKey',
        in: 'cookie',
        name: 'ca_session',
      });

      const logoutPath = Object.keys(document.paths).find((path) => path.endsWith('/auth/logout'));
      expect(logoutPath).toBeDefined();
      const logout = logoutPath === undefined ? undefined : document.paths[logoutPath]?.post;
      expect(logout?.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'X-CSRF-Token', in: 'header', required: true }),
        ]),
      );
      expect(logout?.security).toEqual(
        expect.arrayContaining([expect.objectContaining({ sessionCookie: [] })]),
      );
    });
  });
});

describe('OpenAPI docs disabled (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp({ ENABLE_DOCS: 'false' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['/api/docs', '/api/docs-json'])('returns 404 for %s', async (url) => {
    const response = await app.inject({ method: 'GET', url });
    const body = parseJson<ErrorEnvelope>(response.body);

    expect(response.statusCode).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });
});

describe('Rate limiting (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp({ RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_MS: '60000' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('limits repeated requests and returns the error envelope', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/v1/test/ping' });
    const second = await app.inject({ method: 'GET', url: '/api/v1/test/ping' });
    const body = parseJson<ErrorEnvelope>(second.body);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(body.error.message).toBe('Too many requests');
    expect(body.error.requestId).toMatch(UUID_PATTERN);
    expect(second.headers['x-request-id']).toBe(body.error.requestId);
  });

  it.each(['/api/v1/health/live', '/api/v1/health/ready'])('never limits %s', async (url) => {
    for (let index = 0; index < 3; index += 1) {
      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(200);
    }
  });
});

describe('Body limit (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp({ BODY_LIMIT_BYTES: '128', RATE_LIMIT_MAX: '1000' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns PAYLOAD_TOO_LARGE for an oversized body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/test/validate',
      headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'a'.repeat(500), age: 30 }),
    });
    const body = parseJson<ErrorEnvelope>(response.body);

    expect(response.statusCode).toBe(413);
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.error.message).toBe('Payload too large');
    expect(body.error.requestId).toMatch(UUID_PATTERN);
    expect(response.headers['x-request-id']).toBe(body.error.requestId);
  });
});

describe('Readiness dependency failure (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp({ RATE_LIMIT_MAX: '1000' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns a 503 dependency report when Redis is unavailable', async () => {
    const redis = app.get(RedisService);
    redis.client.disconnect();

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/ready',
      headers: { 'x-request-id': 'redis-down-123' },
    });
    const body = parseJson<ReadyHealthBody>(response.body);

    expect(response.statusCode).toBe(503);
    expect(body).toEqual({ status: 'error', checks: { database: 'up', redis: 'down' } });
    expect(response.headers['x-request-id']).toBe('redis-down-123');
    expect(response.headers['content-type']).toContain('application/json');
    expect(parseJson<Record<string, unknown>>(response.body).error).toBeUndefined();
    expect(response.body).not.toContain('"code"');
    expect(response.body).not.toContain('redis://');
  });
});
