import type { IncomingMessage, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import pino from 'pino';
import { loadConfig } from '../config/config.schema';
import {
  createPinoHttpOptions,
  REDACTED_LOG_PATHS,
  serializeRequest,
  serializeResponse,
} from './logging';

describe('createPinoHttpOptions', () => {
  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    GOOGLE_CLIENT_ID: 'google-client-id-test',
  });
  const options = createPinoHttpOptions(config);

  it('configures redaction for credentials, cookies and provider keys', () => {
    expect(REDACTED_LOG_PATHS).toEqual([
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'req.body.apiKey',
      'body.apiKey',
      'res.headers["set-cookie"]',
      'res.headers["content-disposition"]',
    ]);
    expect(options.redact).toMatchObject({
      paths: [...REDACTED_LOG_PATHS],
      censor: '[Redacted]',
    });
  });

  it('whitelists request and response fields and headers', () => {
    const req = serializeRequest({
      id: 'request-id-1234',
      method: 'GET',
      url: '/api/v1/cvs/123/pdf?private=value',
      remoteAddress: '127.0.0.1',
      headers: {
        'x-request-id': 'request-id-1234',
        'user-agent': 'test-agent',
        origin: 'https://example.test',
        'content-type': 'application/json',
        'content-length': '12',
        cookie: 'session=secret-cookie',
        authorization: 'Bearer secret-token',
        'x-csrf-token': 'secret-csrf',
        'content-disposition': 'attachment; filename="private.pdf"',
        'x-custom-header': 'private-header',
      },
    });

    expect(req).toMatchObject({
      id: 'request-id-1234',
      method: 'GET',
      url: '/api/v1/cvs/123/pdf',
      remoteAddress: '127.0.0.1',
      headers: {
        'x-request-id': 'request-id-1234',
        'content-type': 'application/json',
      },
    });
    expect(JSON.stringify(req)).not.toMatch(
      /cookie|set-cookie|authorization|x-csrf-token|content-disposition|x-custom-header|private\.pdf|secret-/,
    );

    const res = serializeResponse({
      statusCode: 200,
      headers: {
        'x-request-id': 'request-id-1234',
        'content-type': 'application/pdf',
        'content-length': '123',
        'cache-control': 'no-store',
        'set-cookie': 'session=secret-cookie',
        'content-disposition': 'attachment; filename="private.pdf"',
        'x-custom-header': 'private-header',
      },
    });

    expect(res).toMatchObject({
      statusCode: 200,
      headers: {
        'x-request-id': 'request-id-1234',
        'content-type': 'application/pdf',
        'cache-control': 'no-store',
      },
    });
    expect(JSON.stringify(res)).not.toMatch(
      /set-cookie|secret-cookie|content-disposition|private\.pdf|x-custom-header/,
    );
  });

  it('redacts credentials and cookies from pino output', async () => {
    const chunks: string[] = [];
    const destination = new Writable({
      write(
        chunk: Buffer | string,
        _encoding: BufferEncoding,
        callback: (error?: Error | null) => void,
      ) {
        chunks.push(chunk.toString());
        callback();
      },
    });

    const logger = pino({ redact: options.redact, level: 'info' }, destination);

    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer top-secret-token',
            cookie: 'session=top-secret-cookie',
          },
        },
        res: {
          headers: {
            'set-cookie': ['session=top-secret-cookie'],
          },
        },
      },
      'request completed',
    );

    await new Promise<void>((resolve) => setImmediate(resolve));

    const output = chunks.join('');
    expect(output).toContain('[Redacted]');
    expect(output).not.toContain('top-secret-token');
    expect(output).not.toContain('top-secret-cookie');
  });

  it('logs health checks at debug level and failures at warn or error level', () => {
    const customLogLevel = options.customLogLevel;

    if (customLogLevel === undefined) {
      throw new Error('customLogLevel was not configured');
    }

    const request = { url: '/api/v1/health/live' } as IncomingMessage;
    const response = { statusCode: 200 } as ServerResponse;

    expect(customLogLevel(request, response)).toBe('debug');
    expect(customLogLevel({ url: '/api/v1/health/ready' } as IncomingMessage, response)).toBe(
      'debug',
    );
    expect(customLogLevel({ url: '/api/v1/test/ping' } as IncomingMessage, response)).toBe('info');
    expect(
      customLogLevel(
        { url: '/api/v1/test/ping' } as IncomingMessage,
        {
          statusCode: 404,
        } as ServerResponse,
      ),
    ).toBe('warn');
    expect(
      customLogLevel(
        { url: '/api/v1/test/ping' } as IncomingMessage,
        { statusCode: 500 } as ServerResponse,
        new Error('boom'),
      ),
    ).toBe('error');
  });
});
