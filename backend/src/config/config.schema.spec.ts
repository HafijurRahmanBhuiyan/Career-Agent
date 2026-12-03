import { ConfigurationError, loadConfig } from './config.schema';

describe('loadConfig', () => {
  it('applies defaults for valid input', () => {
    const config = loadConfig({});

    expect(config).toEqual({
      nodeEnv: 'development',
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
      webOrigin: 'http://localhost:5173',
      trustProxy: false,
      rateLimitMax: 100,
      rateLimitWindowMs: 60_000,
      bodyLimitBytes: 1_048_576,
      enableDocs: true,
    });
  });

  it('parses and coerces explicit values', () => {
    const config = loadConfig({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: '4321',
      LOG_LEVEL: 'debug',
      WEB_ORIGIN: 'https://career.example.com',
      TRUST_PROXY: 'true',
      RATE_LIMIT_MAX: '10',
      RATE_LIMIT_WINDOW_MS: '1500',
      BODY_LIMIT_BYTES: '2048',
      ENABLE_DOCS: 'false',
    });

    expect(config.port).toBe(4321);
    expect(config.host).toBe('0.0.0.0');
    expect(config.logLevel).toBe('debug');
    expect(config.webOrigin).toBe('https://career.example.com');
    expect(config.trustProxy).toBe(true);
    expect(config.rateLimitMax).toBe(10);
    expect(config.rateLimitWindowMs).toBe(1500);
    expect(config.bodyLimitBytes).toBe(2048);
    expect(config.enableDocs).toBe(false);
  });

  it('rejects an invalid PORT', () => {
    expect(() => loadConfig({ PORT: '70000' })).toThrow(ConfigurationError);
    expect(() => loadConfig({ PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: 'not-a-number' })).toThrow(/PORT/);
  });

  it('rejects a wildcard WEB_ORIGIN', () => {
    expect(() => loadConfig({ WEB_ORIGIN: 'https://*.example.com' })).toThrow(
      /WEB_ORIGIN.*wildcard/,
    );
  });

  it('rejects a WEB_ORIGIN with a trailing slash', () => {
    expect(() => loadConfig({ WEB_ORIGIN: 'http://localhost:5173/' })).toThrow(
      /WEB_ORIGIN.*exact origin/,
    );
  });

  it('rejects a non-HTTPS WEB_ORIGIN in production', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', WEB_ORIGIN: 'http://career.example.com' }),
    ).toThrow(/WEB_ORIGIN.*https/);
  });

  it('disables docs by default in production', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://career.example.com',
    });

    expect(config.enableDocs).toBe(false);
  });

  it('allows docs to be enabled explicitly in production', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://career.example.com',
      ENABLE_DOCS: 'true',
    });

    expect(config.enableDocs).toBe(true);
  });
});
