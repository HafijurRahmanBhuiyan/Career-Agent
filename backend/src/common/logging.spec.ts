import type { IncomingMessage, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import pino from 'pino';
import { loadConfig } from '../config/config.schema';
import { createPinoHttpOptions, REDACTED_LOG_PATHS } from './logging';

describe('createPinoHttpOptions', () => {
  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    GOOGLE_CLIENT_ID: 'google-client-id-test',
  });
  const options = createPinoHttpOptions(config);

  it('configures redaction for credentials and cookies', () => {
    expect(REDACTED_LOG_PATHS).toEqual([
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
    ]);
    expect(options.redact).toMatchObject({
      paths: [...REDACTED_LOG_PATHS],
      censor: '[Redacted]',
    });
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
