import { ConfigurationError, loadConfig } from './config.schema';

const LOCAL_ENV = {
  DATABASE_URL: 'postgresql://local_user:local_pass@127.0.0.1:5432/career_agent?schema=public',
  REDIS_URL: 'redis://:local_pass@127.0.0.1:6379',
  GOOGLE_CLIENT_ID: 'google-client-id-test',
  ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') }),
  ENCRYPTION_KEY_ID: 'test',
};

describe('loadConfig', () => {
  it('applies defaults for valid input', () => {
    const config = loadConfig(LOCAL_ENV);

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
      databaseUrl: LOCAL_ENV.DATABASE_URL,
      databasePoolMax: 10,
      redisUrl: LOCAL_ENV.REDIS_URL,
      googleClientId: LOCAL_ENV.GOOGLE_CLIENT_ID,
      cookieSecure: false,
      sessionAbsoluteTtlDays: 30,
      sessionIdleTtlDays: 7,
      maxSessionsPerUser: 10,
      nonceTtlSeconds: 300,
      authRateLimitMax: 10,
      authRateLimitWindowMs: 60_000,
      encryptionKeys: { test: Buffer.alloc(32, 7).toString('base64') },
      encryptionKeyId: 'test',
      aiRequestsPerMinute: 20,
      aiDailyTokenLimit: 300_000,
      aiDailyTokenLimitMax: 5_000_000,
      aiRequestTimeoutMs: 30_000,
      aiMaxAttempts: 3,
      aiTotalTimeoutMs: 60_000,
      aiBatchRequestTimeoutMs: 90_000,
      aiBatchTotalTimeoutMs: 180_000,
      aiAllowPrivateBaseUrls: false,
      adzunaAppId: undefined,
      adzunaAppKey: undefined,
      jobsCacheTtlSeconds: 900,
      jobsRequestsPerMinute: 20,
      jobsProviderTimeoutMs: 8000,
      adzunaBaseUrl: 'https://api.adzuna.com/v1/api',
      arbeitnowBaseUrl: 'https://www.arbeitnow.com/api/job-board-api',
      remoteokBaseUrl: 'https://remoteok.com/api',
      githubClientId: undefined,
      githubClientSecret: undefined,
      githubOauthBaseUrl: 'https://github.com',
      githubApiBaseUrl: 'https://api.github.com',
      linkedinClientId: undefined,
      linkedinClientSecret: undefined,
      linkedinOauthBaseUrl: 'https://www.linkedin.com',
      linkedinApiBaseUrl: 'https://api.linkedin.com',
      linkedinApiVersion: '202611',
      linkedinPublishesPerHour: 5,
      linkedinGenerationsPerMinute: 6,
      oauthStateTtlSeconds: 600,
      githubRequestsPerMinute: 12,
      workerConcurrency: 2,
      runWorkerInApi: false,
      analysisMaxFiles: 12,
      analysisMaxFileBytes: 40_000,
      analysisMaxTotalBytes: 120_000,
      analysisMaxActiveTasksPerUser: 5,
      analysisRequestsPerMinute: 5,
      analysisMaxOutputTokens: 6_000,
      gmailClientId: undefined,
      gmailClientSecret: undefined,
      googleOauthBaseUrl: 'https://accounts.google.com',
      googleTokenBaseUrl: 'https://oauth2.googleapis.com',
      gmailApiBaseUrl: 'https://gmail.googleapis.com',
      googleUserinfoBaseUrl: 'https://openidconnect.googleapis.com',
      gmailInitialDays: 30,
      gmailInitialMaxMessages: 100,
      gmailBodyChars: 3000,
      gmailSyncsPerMinute: 3,
      gmailRefreshSkewSeconds: 60,
      gmailIncludeJobAlerts: false,
      assistantDebugReplies: false,
      assistantMaxSteps: 4,
      assistantMaxToolCalls: 6,
      assistantTotalTimeoutMs: 90_000,
      assistantMessagesPerMinute: 6,
      assistantHistoryMessages: 8,
      assistantToolOutputChars: 4_000,
      taskQueuePrefix: 'career-agent',
      assistantStreamIdleMs: 30_000,
      assistantStreamHeartbeatMs: 15_000,
    });
  });

  it('parses and coerces explicit values', () => {
    const config = loadConfig({
      ...LOCAL_ENV,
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
      DATABASE_POOL_MAX: '25',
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
    expect(config.databasePoolMax).toBe(25);
  });

  it('rejects an invalid PORT', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, PORT: '70000' })).toThrow(ConfigurationError);
    expect(() => loadConfig({ ...LOCAL_ENV, PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...LOCAL_ENV, PORT: 'not-a-number' })).toThrow(/PORT/);
  });

  it('enforces assistant configuration ranges', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_MAX_STEPS: '9' })).toThrow(
      /ASSISTANT_MAX_STEPS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_MAX_TOOL_CALLS: '0' })).toThrow(
      /ASSISTANT_MAX_TOOL_CALLS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_TOTAL_TIMEOUT_MS: '9999' })).toThrow(
      /ASSISTANT_TOTAL_TIMEOUT_MS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_HISTORY_MESSAGES: '21' })).toThrow(
      /ASSISTANT_HISTORY_MESSAGES/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_STREAM_IDLE_MS: '4999' })).toThrow(
      /ASSISTANT_STREAM_IDLE_MS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_STREAM_IDLE_MS: '120001' })).toThrow(
      /ASSISTANT_STREAM_IDLE_MS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_STREAM_HEARTBEAT_MS: '4999' })).toThrow(
      /ASSISTANT_STREAM_HEARTBEAT_MS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ASSISTANT_STREAM_HEARTBEAT_MS: '120001' })).toThrow(
      /ASSISTANT_STREAM_HEARTBEAT_MS/,
    );
    expect(
      loadConfig({
        ...LOCAL_ENV,
        ASSISTANT_STREAM_IDLE_MS: '5000',
        ASSISTANT_STREAM_HEARTBEAT_MS: '5000',
      }),
    ).toMatchObject({ assistantStreamIdleMs: 5000, assistantStreamHeartbeatMs: 5000 });
  });

  it('requires the maximum account budget to be at least the default budget', () => {
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        AI_DAILY_TOKEN_LIMIT: '400000',
        AI_DAILY_TOKEN_LIMIT_MAX: '300000',
      }),
    ).toThrow(/AI_DAILY_TOKEN_LIMIT_MAX/);
  });

  it('validates worker and repository-analysis limits', () => {
    const config = loadConfig({
      ...LOCAL_ENV,
      WORKER_CONCURRENCY: '4',
      RUN_WORKER_IN_API: 'true',
      ANALYSIS_MAX_FILES: '20',
      ANALYSIS_MAX_FILE_BYTES: '50000',
      ANALYSIS_MAX_TOTAL_BYTES: '200000',
      ANALYSIS_MAX_ACTIVE_TASKS_PER_USER: '8',
      ANALYSIS_REQUESTS_PER_MINUTE: '7',
      ANALYSIS_MAX_OUTPUT_TOKENS: '12000',
      TASK_QUEUE_PREFIX: 'test-prefix',
    });
    expect(config).toMatchObject({
      workerConcurrency: 4,
      runWorkerInApi: true,
      analysisMaxFiles: 20,
      analysisMaxFileBytes: 50_000,
      analysisMaxTotalBytes: 200_000,
      analysisMaxActiveTasksPerUser: 8,
      analysisRequestsPerMinute: 7,
      analysisMaxOutputTokens: 12_000,
      taskQueuePrefix: 'test-prefix',
    });
    expect(() => loadConfig({ ...LOCAL_ENV, WORKER_CONCURRENCY: '11' })).toThrow(
      /WORKER_CONCURRENCY/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ANALYSIS_MAX_FILES: '31' })).toThrow(
      /ANALYSIS_MAX_FILES/,
    );
  });

  it('bounds repository-analysis output tokens', () => {
    expect(
      loadConfig({ ...LOCAL_ENV, ANALYSIS_MAX_OUTPUT_TOKENS: '500' }).analysisMaxOutputTokens,
    ).toBe(500);
    expect(
      loadConfig({ ...LOCAL_ENV, ANALYSIS_MAX_OUTPUT_TOKENS: '16000' }).analysisMaxOutputTokens,
    ).toBe(16_000);
    expect(() => loadConfig({ ...LOCAL_ENV, ANALYSIS_MAX_OUTPUT_TOKENS: '499' })).toThrow(
      /ANALYSIS_MAX_OUTPUT_TOKENS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, ANALYSIS_MAX_OUTPUT_TOKENS: '16001' })).toThrow(
      /ANALYSIS_MAX_OUTPUT_TOKENS/,
    );
  });

  it('rejects a wildcard WEB_ORIGIN', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, WEB_ORIGIN: 'https://*.example.com' })).toThrow(
      /WEB_ORIGIN.*wildcard/,
    );
  });

  it('rejects a WEB_ORIGIN with a trailing slash', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, WEB_ORIGIN: 'http://localhost:5173/' })).toThrow(
      /WEB_ORIGIN.*exact origin/,
    );
  });

  it('rejects a non-HTTPS WEB_ORIGIN in production', () => {
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'http://career.example.com',
      }),
    ).toThrow(/WEB_ORIGIN.*https/);
  });

  it('disables docs by default in production', () => {
    const config = loadConfig({
      ...LOCAL_ENV,
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://career.example.com',
    });

    expect(config.enableDocs).toBe(false);
  });

  it('allows docs to be enabled explicitly in production', () => {
    const config = loadConfig({
      ...LOCAL_ENV,
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://career.example.com',
      ENABLE_DOCS: 'true',
    });

    expect(config.enableDocs).toBe(true);
  });

  it('requires GOOGLE_CLIENT_ID', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, GOOGLE_CLIENT_ID: undefined })).toThrow(
      /GOOGLE_CLIENT_ID/,
    );
  });

  it('rejects an idle session TTL above the absolute TTL', () => {
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        SESSION_IDLE_TTL_DAYS: '91',
      }),
    ).toThrow(/SESSION_IDLE_TTL_DAYS/);
  });

  it('requires COOKIE_SECURE to be true in production', () => {
    expect(() =>
      loadConfig({ ...LOCAL_ENV, NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('allows COOKIE_SECURE to be false outside production', () => {
    const config = loadConfig({ ...LOCAL_ENV, COOKIE_SECURE: 'false' });

    expect(config.cookieSecure).toBe(false);
  });

  it('validates the encryption keyring and active key id without exposing key material', () => {
    const secretMaterial = 'not-a-valid-encryption-key';
    expect(() =>
      loadConfig({ ...LOCAL_ENV, ENCRYPTION_KEYS: JSON.stringify({ test: secretMaterial }) }),
    ).toThrow(/ENCRYPTION_KEYS/);
    expect(() =>
      loadConfig({ ...LOCAL_ENV, ENCRYPTION_KEYS: '{invalid-json-secretMaterial}' }),
    ).toThrow(/ENCRYPTION_KEYS/);
    expect(() => loadConfig({ ...LOCAL_ENV, ENCRYPTION_KEY_ID: 'missing' })).toThrow(
      /ENCRYPTION_KEY_ID/,
    );
    try {
      loadConfig({ ...LOCAL_ENV, ENCRYPTION_KEYS: JSON.stringify({ test: secretMaterial }) });
    } catch (error) {
      expect((error as Error).message).not.toContain(secretMaterial);
    }
  });

  it('rejects private provider URLs in production and enforces AI setting ranges', () => {
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://career.example.com',
        AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      }),
    ).toThrow(/AI_ALLOW_PRIVATE_BASE_URLS/);
    expect(() => loadConfig({ ...LOCAL_ENV, AI_REQUESTS_PER_MINUTE: '601' })).toThrow(
      /AI_REQUESTS_PER_MINUTE/,
    );
    expect(() =>
      loadConfig({ ...LOCAL_ENV, AI_REQUEST_TIMEOUT_MS: '30000', AI_TOTAL_TIMEOUT_MS: '20000' }),
    ).toThrow(/AI_TOTAL_TIMEOUT_MS/);
    expect(() => loadConfig({ ...LOCAL_ENV, AI_BATCH_REQUEST_TIMEOUT_MS: '4999' })).toThrow(
      /AI_BATCH_REQUEST_TIMEOUT_MS/,
    );
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        AI_BATCH_REQUEST_TIMEOUT_MS: '90000',
        AI_BATCH_TOTAL_TIMEOUT_MS: '89999',
      }),
    ).toThrow(/AI_BATCH_TOTAL_TIMEOUT_MS/);
    expect(loadConfig({ ...LOCAL_ENV, AI_BATCH_REQUEST_TIMEOUT_MS: '40000' })).toMatchObject({
      aiBatchRequestTimeoutMs: 40_000,
      aiBatchTotalTimeoutMs: 180_000,
    });
  });

  it('rejects assistant debug replies in production and allows it outside production', () => {
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://career.example.com',
        ASSISTANT_DEBUG_REPLIES: 'true',
      }),
    ).toThrow(/ASSISTANT_DEBUG_REPLIES/);
    expect(loadConfig({ ...LOCAL_ENV, ASSISTANT_DEBUG_REPLIES: 'true' })).toMatchObject({
      assistantDebugReplies: true,
    });
    expect(loadConfig(LOCAL_ENV)).toMatchObject({ assistantDebugReplies: false });
  });

  it('validates job-provider credentials, limits and development URL overrides', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, ADZUNA_APP_ID: 'id' })).toThrow(/ADZUNA_APP_ID/);
    expect(() => loadConfig({ ...LOCAL_ENV, JOBS_CACHE_TTL_SECONDS: '59' })).toThrow(
      /JOBS_CACHE_TTL_SECONDS/,
    );
    expect(() =>
      loadConfig({ ...LOCAL_ENV, NODE_ENV: 'production', ADZUNA_BASE_URL: 'https://example.test' }),
    ).toThrow(/ADZUNA_BASE_URL/);
    const config = loadConfig({
      ...LOCAL_ENV,
      ADZUNA_APP_ID: 'id',
      ADZUNA_APP_KEY: 'key',
      ADZUNA_BASE_URL: 'http://127.0.0.1:9',
    });
    expect(config.adzunaAppId).toBe('id');
    expect(config.adzunaAppKey).toBe('key');
    expect(config.adzunaBaseUrl).toBe('http://127.0.0.1:9');
  });

  it('validates GitHub OAuth credentials, limits and development URL overrides', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, GITHUB_CLIENT_ID: 'client-id' })).toThrow(
      /GITHUB_CLIENT_ID/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, OAUTH_STATE_TTL_SECONDS: '59' })).toThrow(
      /OAUTH_STATE_TTL_SECONDS/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, GITHUB_REQUESTS_PER_MINUTE: '121' })).toThrow(
      /GITHUB_REQUESTS_PER_MINUTE/,
    );
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://career.example.com',
        GITHUB_API_BASE_URL: 'https://api.example.test',
      }),
    ).toThrow(/GITHUB_API_BASE_URL/);
    const config = loadConfig({
      ...LOCAL_ENV,
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret',
      GITHUB_OAUTH_BASE_URL: 'http://127.0.0.1:9999',
      GITHUB_API_BASE_URL: 'http://127.0.0.1:9998',
      OAUTH_STATE_TTL_SECONDS: '300',
      GITHUB_REQUESTS_PER_MINUTE: '20',
    });
    expect(config.githubClientId).toBe('client-id');
    expect(config.githubOauthBaseUrl).toBe('http://127.0.0.1:9999');
    expect(config.githubApiBaseUrl).toBe('http://127.0.0.1:9998');
    expect(config.oauthStateTtlSeconds).toBe(300);
    expect(config.githubRequestsPerMinute).toBe(20);
  });

  it('validates LinkedIn credentials, version, rate limit, and non-production URL overrides', () => {
    expect(() => loadConfig({ ...LOCAL_ENV, LINKEDIN_CLIENT_ID: 'client-id' })).toThrow(
      /LINKEDIN_CLIENT_ID/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, LINKEDIN_API_VERSION: '2026-11' })).toThrow(
      /LINKEDIN_API_VERSION/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, LINKEDIN_PUBLISHES_PER_HOUR: '61' })).toThrow(
      /LINKEDIN_PUBLISHES_PER_HOUR/,
    );
    expect(() => loadConfig({ ...LOCAL_ENV, LINKEDIN_GENERATIONS_PER_MINUTE: '0' })).toThrow(
      /LINKEDIN_GENERATIONS_PER_MINUTE/,
    );
    expect(() =>
      loadConfig({
        ...LOCAL_ENV,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://career.example.com',
        LINKEDIN_API_BASE_URL: 'https://api.example.test',
      }),
    ).toThrow(/LINKEDIN_API_BASE_URL/);
    const config = loadConfig({
      ...LOCAL_ENV,
      LINKEDIN_CLIENT_ID: 'linkedin-client',
      LINKEDIN_CLIENT_SECRET: 'linkedin-secret',
      LINKEDIN_API_VERSION: '202611',
      LINKEDIN_PUBLISHES_PER_HOUR: '7',
      LINKEDIN_GENERATIONS_PER_MINUTE: '9',
      LINKEDIN_OAUTH_BASE_URL: 'http://127.0.0.1:9997',
      LINKEDIN_API_BASE_URL: 'http://127.0.0.1:9996',
    });
    expect(config).toMatchObject({
      linkedinClientId: 'linkedin-client',
      linkedinOauthBaseUrl: 'http://127.0.0.1:9997',
      linkedinApiBaseUrl: 'http://127.0.0.1:9996',
      linkedinApiVersion: '202611',
      linkedinPublishesPerHour: 7,
      linkedinGenerationsPerMinute: 9,
    });
  });

  it('requires DATABASE_URL and REDIS_URL', () => {
    expect(() => loadConfig({ REDIS_URL: LOCAL_ENV.REDIS_URL })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: LOCAL_ENV.DATABASE_URL })).toThrow(/REDIS_URL/);
  });

  it('rejects connection URLs with unexpected protocols', () => {
    expect(() =>
      loadConfig({ ...LOCAL_ENV, DATABASE_URL: 'mysql://user:pass@127.0.0.1/career_agent' }),
    ).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...LOCAL_ENV, REDIS_URL: 'http://127.0.0.1:6379' })).toThrow(
      /REDIS_URL/,
    );
  });

  it('does not include connection URLs or passwords in validation errors', () => {
    const databaseUrl =
      'postgresql://local_user:super-secret-password@127.0.0.1:5432/db?schema=public';
    let caught: unknown;

    try {
      loadConfig({
        DATABASE_URL: databaseUrl,
        REDIS_URL: 'redis://:super-secret-password@127.0.0.1:6379',
        PORT: 'not-a-number',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigurationError);
    const message = (caught as Error).message;
    expect(message).not.toContain('super-secret-password');
    expect(message).not.toContain(databaseUrl);
    expect(message).not.toContain('redis://');
  });
});
