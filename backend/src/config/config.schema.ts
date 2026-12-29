import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const NODE_ENVS = ['development', 'test', 'production'] as const;
const POSTGRES_PROTOCOLS = ['postgresql:', 'postgres:'] as const;
const REDIS_PROTOCOLS = ['redis:', 'rediss:'] as const;
export const ADZUNA_COUNTRIES = [
  'gb',
  'us',
  'at',
  'au',
  'be',
  'br',
  'ca',
  'ch',
  'de',
  'es',
  'fr',
  'in',
  'it',
  'mx',
  'nl',
  'nz',
  'pl',
  'sg',
  'za',
] as const;
const ENCRYPTION_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const SENSITIVE_ENV_KEYS = [
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'REDIS_URL',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'GITHUB_CLIENT_SECRET',
  'LINKEDIN_CLIENT_SECRET',
] as const;

function parseBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return value;
}

const booleanWithDefault = (defaultValue: boolean) =>
  z.preprocess((value) => parseBoolean(value) ?? defaultValue, z.boolean());

function isConnectionUrl(value: string, protocols: readonly string[]): boolean {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function redactSensitiveValues(message: string, env: Record<string, string | undefined>): string {
  let redacted = message;
  for (const key of SENSITIVE_ENV_KEYS) {
    const value = env[key];
    if (typeof value === 'string' && value.length > 0) {
      redacted = redacted.split(value).join('[Redacted]');
    }
  }
  return redacted;
}

const rawEnvSchema = z
  .object({
    NODE_ENV: z.enum(NODE_ENVS).default('development'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    WEB_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    TRUST_PROXY: booleanWithDefault(false),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1_048_576),
    ENABLE_DOCS: z.preprocess(parseBoolean, z.boolean().optional()),
    DATABASE_URL: z
      .string()
      .min(1)
      .refine((value) => isConnectionUrl(value, POSTGRES_PROTOCOLS), {
        message: 'must be a postgresql:// or postgres:// URL',
      }),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    REDIS_URL: z
      .string()
      .min(1)
      .refine((value) => isConnectionUrl(value, REDIS_PROTOCOLS), {
        message: 'must be a redis:// or rediss:// URL',
      }),
    GOOGLE_CLIENT_ID: z.string().trim().min(1),
    COOKIE_SECURE: z.preprocess(parseBoolean, z.boolean().optional()),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    SESSION_IDLE_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    MAX_SESSIONS_PER_USER: z.coerce.number().int().min(1).max(100).default(10),
    NONCE_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1).default(60_000),
    ENCRYPTION_KEYS: z.preprocess(
      (value) => {
        if (typeof value !== 'string') return value;
        try {
          return JSON.parse(value) as unknown;
        } catch {
          return undefined;
        }
      },
      z
        .record(
          z.string().regex(ENCRYPTION_KEY_ID_PATTERN),
          z
            .string()
            .regex(/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/)
            .refine((value) => Buffer.from(value, 'base64').byteLength === 32, {
              message: 'must decode to exactly 32 bytes',
            }),
        )
        .refine((value) => Object.keys(value).length > 0, {
          message: 'must contain at least one encryption key',
        }),
    ),
    ENCRYPTION_KEY_ID: z.string().regex(ENCRYPTION_KEY_ID_PATTERN),
    AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(20),
    AI_DAILY_TOKEN_LIMIT: z.coerce.number().int().min(1000).max(100_000_000).default(300_000),
    AI_DAILY_TOKEN_LIMIT_MAX: z.coerce.number().int().min(1000).max(100_000_000).default(5_000_000),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(30_000),
    AI_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(6).default(3),
    AI_TOTAL_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
    AI_BATCH_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300_000).default(90_000),
    AI_BATCH_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300_000).default(180_000),
    AI_ALLOW_PRIVATE_BASE_URLS: booleanWithDefault(false),
    ADZUNA_APP_ID: z.string().trim().min(1).optional(),
    ADZUNA_APP_KEY: z.string().trim().min(1).optional(),
    JOBS_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
    JOBS_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(20),
    JOBS_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
    ADZUNA_BASE_URL: z.string().url().optional(),
    ARBEITNOW_BASE_URL: z.string().url().optional(),
    REMOTEOK_BASE_URL: z.string().url().optional(),
    GITHUB_CLIENT_ID: z.string().trim().min(1).optional(),
    GITHUB_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GITHUB_OAUTH_BASE_URL: z.string().url().optional(),
    GITHUB_API_BASE_URL: z.string().url().optional(),
    LINKEDIN_CLIENT_ID: z.string().trim().min(1).optional(),
    LINKEDIN_CLIENT_SECRET: z.string().trim().min(1).optional(),
    LINKEDIN_OAUTH_BASE_URL: z.string().url().optional(),
    LINKEDIN_API_BASE_URL: z.string().url().optional(),
    LINKEDIN_API_VERSION: z
      .string()
      .regex(/^\d{6}$/)
      .default('202611'),
    LINKEDIN_PUBLISHES_PER_HOUR: z.coerce.number().int().min(1).max(60).default(5),
    LINKEDIN_GENERATIONS_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(6),
    GMAIL_CLIENT_ID: z.string().trim().min(1).optional(),
    GMAIL_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GOOGLE_OAUTH_BASE_URL: z.string().url().optional(),
    GOOGLE_TOKEN_BASE_URL: z.string().url().optional(),
    GMAIL_API_BASE_URL: z.string().url().optional(),
    GOOGLE_USERINFO_BASE_URL: z.string().url().optional(),
    GMAIL_INITIAL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    GMAIL_INITIAL_MAX_MESSAGES: z.coerce.number().int().min(10).max(500).default(100),
    GMAIL_BODY_CHARS: z.coerce.number().int().min(500).max(8000).default(3000),
    GMAIL_SYNCS_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(3),
    GMAIL_REFRESH_SKEW_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
    GMAIL_INCLUDE_JOB_ALERTS: booleanWithDefault(false),
    ASSISTANT_MAX_STEPS: z.coerce.number().int().min(1).max(8).default(4),
    ASSISTANT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(12).default(6),
    ASSISTANT_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(300_000).default(90_000),
    ASSISTANT_MESSAGES_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(6),
    ASSISTANT_HISTORY_MESSAGES: z.coerce.number().int().min(0).max(20).default(8),
    ASSISTANT_TOOL_OUTPUT_CHARS: z.coerce.number().int().min(500).max(12_000).default(4_000),
    ASSISTANT_DEBUG_REPLIES: booleanWithDefault(false),
    ASSISTANT_STREAM_IDLE_MS: z.coerce.number().int().min(5_000).max(120_000).default(30_000),
    ASSISTANT_STREAM_HEARTBEAT_MS: z.coerce.number().int().min(5_000).max(120_000).default(15_000),
    OAUTH_STATE_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
    GITHUB_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(12),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    RUN_WORKER_IN_API: booleanWithDefault(false),
    ANALYSIS_MAX_FILES: z.coerce.number().int().min(1).max(30).default(12),
    ANALYSIS_MAX_FILE_BYTES: z.coerce.number().int().min(1).default(40_000),
    ANALYSIS_MAX_TOTAL_BYTES: z.coerce.number().int().min(1).default(120_000),
    ANALYSIS_MAX_ACTIVE_TASKS_PER_USER: z.coerce.number().int().min(1).default(5),
    ANALYSIS_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(5),
    ANALYSIS_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(500).max(16_000).default(6_000),
    TASK_QUEUE_PREFIX: z.string().min(1).max(100).default('career-agent'),
  })
  .superRefine((env, ctx) => {
    if ((env.ADZUNA_APP_ID === undefined) !== (env.ADZUNA_APP_KEY === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADZUNA_APP_ID'],
        message: 'both Adzuna credentials must be set together',
      });
    }
    if ((env.GITHUB_CLIENT_ID === undefined) !== (env.GITHUB_CLIENT_SECRET === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['GITHUB_CLIENT_ID'],
        message: 'both GitHub OAuth credentials must be set together',
      });
    }
    if ((env.LINKEDIN_CLIENT_ID === undefined) !== (env.LINKEDIN_CLIENT_SECRET === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['LINKEDIN_CLIENT_ID'],
        message: 'both LinkedIn OAuth credentials must be set together',
      });
    }

    if ((env.GMAIL_CLIENT_ID === undefined) !== (env.GMAIL_CLIENT_SECRET === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['GMAIL_CLIENT_ID'],
        message: 'both Gmail OAuth credentials must be set together',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['ADZUNA_BASE_URL', 'ARBEITNOW_BASE_URL', 'REMOTEOK_BASE_URL'] as const) {
        if (env[key] !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'provider URL overrides are not allowed in production',
          });
      }
      for (const key of ['GITHUB_OAUTH_BASE_URL', 'GITHUB_API_BASE_URL'] as const) {
        if (env[key] !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'provider URL overrides are not allowed in production',
          });
      }
      for (const key of ['LINKEDIN_OAUTH_BASE_URL', 'LINKEDIN_API_BASE_URL'] as const) {
        if (env[key] !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'provider URL overrides are not allowed in production',
          });
      }
    }
    if (
      env.ENCRYPTION_KEYS === undefined ||
      env.ENCRYPTION_KEY_ID === undefined ||
      !(env.ENCRYPTION_KEY_ID in env.ENCRYPTION_KEYS)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ENCRYPTION_KEY_ID'],
        message: 'must refer to an id in ENCRYPTION_KEYS',
      });
    }

    if (env.AI_TOTAL_TIMEOUT_MS < env.AI_REQUEST_TIMEOUT_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_TOTAL_TIMEOUT_MS'],
        message: 'must be at least AI_REQUEST_TIMEOUT_MS',
      });
    }

    if (env.AI_BATCH_TOTAL_TIMEOUT_MS < env.AI_BATCH_REQUEST_TIMEOUT_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_BATCH_TOTAL_TIMEOUT_MS'],
        message: 'must be at least AI_BATCH_REQUEST_TIMEOUT_MS',
      });
    }

    if (env.AI_DAILY_TOKEN_LIMIT_MAX < env.AI_DAILY_TOKEN_LIMIT) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_DAILY_TOKEN_LIMIT_MAX'],
        message: 'must be at least AI_DAILY_TOKEN_LIMIT',
      });
    }

    if (env.NODE_ENV === 'production') {
      for (const [key, value] of [
        ['GOOGLE_OAUTH_BASE_URL', env.GOOGLE_OAUTH_BASE_URL],
        ['GOOGLE_TOKEN_BASE_URL', env.GOOGLE_TOKEN_BASE_URL],
        ['GMAIL_API_BASE_URL', env.GMAIL_API_BASE_URL],
        ['GOOGLE_USERINFO_BASE_URL', env.GOOGLE_USERINFO_BASE_URL],
      ] as const) {
        if (value === undefined) continue;
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'must not be overridden in production',
        });
      }
    }
    if (env.NODE_ENV === 'production' && env.AI_ALLOW_PRIVATE_BASE_URLS) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_ALLOW_PRIVATE_BASE_URLS'],
        message: 'must be false in production',
      });
    }

    if (env.NODE_ENV === 'production' && env.ASSISTANT_DEBUG_REPLIES) {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSISTANT_DEBUG_REPLIES'],
        message: 'must be false in production',
      });
    }

    if (env.SESSION_IDLE_TTL_DAYS > env.SESSION_ABSOLUTE_TTL_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_IDLE_TTL_DAYS'],
        message: 'must not exceed SESSION_ABSOLUTE_TTL_DAYS',
      });
    }

    if (env.NODE_ENV === 'production' && env.COOKIE_SECURE === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }

    if (env.WEB_ORIGIN.includes('*')) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'must be an exact origin and must not contain a wildcard',
      });
      return;
    }

    let url: URL;
    try {
      url = new URL(env.WEB_ORIGIN);
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'must be a valid absolute URL origin',
      });
      return;
    }

    if (url.origin !== env.WEB_ORIGIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'must be an exact origin without a path, query, fragment or trailing slash',
      });
    }

    if (env.NODE_ENV === 'production' && url.protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'must use https:// in production',
      });
    }
  });

export const envSchema = rawEnvSchema.transform((env) => ({
  nodeEnv: env.NODE_ENV,
  host: env.HOST,
  port: env.PORT,
  logLevel: env.LOG_LEVEL,
  webOrigin: env.WEB_ORIGIN,
  trustProxy: env.TRUST_PROXY,
  rateLimitMax: env.RATE_LIMIT_MAX,
  rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
  bodyLimitBytes: env.BODY_LIMIT_BYTES,
  enableDocs: env.ENABLE_DOCS ?? env.NODE_ENV !== 'production',
  databaseUrl: env.DATABASE_URL,
  databasePoolMax: env.DATABASE_POOL_MAX,
  redisUrl: env.REDIS_URL,
  googleClientId: env.GOOGLE_CLIENT_ID,
  cookieSecure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  sessionAbsoluteTtlDays: env.SESSION_ABSOLUTE_TTL_DAYS,
  sessionIdleTtlDays: env.SESSION_IDLE_TTL_DAYS,
  maxSessionsPerUser: env.MAX_SESSIONS_PER_USER,
  nonceTtlSeconds: env.NONCE_TTL_SECONDS,
  authRateLimitMax: env.AUTH_RATE_LIMIT_MAX,
  authRateLimitWindowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
  encryptionKeys: env.ENCRYPTION_KEYS,
  encryptionKeyId: env.ENCRYPTION_KEY_ID,
  aiRequestsPerMinute: env.AI_REQUESTS_PER_MINUTE,
  aiDailyTokenLimit: env.AI_DAILY_TOKEN_LIMIT,
  aiDailyTokenLimitMax: env.AI_DAILY_TOKEN_LIMIT_MAX,
  aiRequestTimeoutMs: env.AI_REQUEST_TIMEOUT_MS,
  aiMaxAttempts: env.AI_MAX_ATTEMPTS,
  aiTotalTimeoutMs: env.AI_TOTAL_TIMEOUT_MS,
  aiBatchRequestTimeoutMs: env.AI_BATCH_REQUEST_TIMEOUT_MS,
  aiBatchTotalTimeoutMs: env.AI_BATCH_TOTAL_TIMEOUT_MS,
  aiAllowPrivateBaseUrls: env.AI_ALLOW_PRIVATE_BASE_URLS,
  adzunaAppId: env.ADZUNA_APP_ID,
  adzunaAppKey: env.ADZUNA_APP_KEY,
  jobsCacheTtlSeconds: env.JOBS_CACHE_TTL_SECONDS,
  jobsRequestsPerMinute: env.JOBS_REQUESTS_PER_MINUTE,
  jobsProviderTimeoutMs: env.JOBS_PROVIDER_TIMEOUT_MS,
  adzunaBaseUrl: env.ADZUNA_BASE_URL ?? 'https://api.adzuna.com/v1/api',
  arbeitnowBaseUrl: env.ARBEITNOW_BASE_URL ?? 'https://www.arbeitnow.com/api/job-board-api',
  remoteokBaseUrl: env.REMOTEOK_BASE_URL ?? 'https://remoteok.com/api',
  githubClientId: env.GITHUB_CLIENT_ID,
  githubClientSecret: env.GITHUB_CLIENT_SECRET,
  githubOauthBaseUrl: env.GITHUB_OAUTH_BASE_URL ?? 'https://github.com',
  githubApiBaseUrl: env.GITHUB_API_BASE_URL ?? 'https://api.github.com',
  linkedinClientId: env.LINKEDIN_CLIENT_ID,
  linkedinClientSecret: env.LINKEDIN_CLIENT_SECRET,
  linkedinOauthBaseUrl: env.LINKEDIN_OAUTH_BASE_URL ?? 'https://www.linkedin.com',
  linkedinApiBaseUrl: env.LINKEDIN_API_BASE_URL ?? 'https://api.linkedin.com',
  linkedinApiVersion: env.LINKEDIN_API_VERSION,
  linkedinPublishesPerHour: env.LINKEDIN_PUBLISHES_PER_HOUR,
  linkedinGenerationsPerMinute: env.LINKEDIN_GENERATIONS_PER_MINUTE,
  gmailClientId: env.GMAIL_CLIENT_ID,
  gmailClientSecret: env.GMAIL_CLIENT_SECRET,
  googleOauthBaseUrl: env.GOOGLE_OAUTH_BASE_URL ?? 'https://accounts.google.com',
  googleTokenBaseUrl: env.GOOGLE_TOKEN_BASE_URL ?? 'https://oauth2.googleapis.com',
  gmailApiBaseUrl: env.GMAIL_API_BASE_URL ?? 'https://gmail.googleapis.com',
  googleUserinfoBaseUrl: env.GOOGLE_USERINFO_BASE_URL ?? 'https://openidconnect.googleapis.com',
  gmailInitialDays: env.GMAIL_INITIAL_DAYS,
  gmailInitialMaxMessages: env.GMAIL_INITIAL_MAX_MESSAGES,
  gmailBodyChars: env.GMAIL_BODY_CHARS,
  gmailSyncsPerMinute: env.GMAIL_SYNCS_PER_MINUTE,
  gmailRefreshSkewSeconds: env.GMAIL_REFRESH_SKEW_SECONDS,
  gmailIncludeJobAlerts: env.GMAIL_INCLUDE_JOB_ALERTS,
  assistantMaxSteps: env.ASSISTANT_MAX_STEPS,
  assistantMaxToolCalls: env.ASSISTANT_MAX_TOOL_CALLS,
  assistantTotalTimeoutMs: env.ASSISTANT_TOTAL_TIMEOUT_MS,
  assistantMessagesPerMinute: env.ASSISTANT_MESSAGES_PER_MINUTE,
  assistantHistoryMessages: env.ASSISTANT_HISTORY_MESSAGES,
  assistantToolOutputChars: env.ASSISTANT_TOOL_OUTPUT_CHARS,
  assistantDebugReplies: env.ASSISTANT_DEBUG_REPLIES,
  assistantStreamIdleMs: env.ASSISTANT_STREAM_IDLE_MS,
  assistantStreamHeartbeatMs: env.ASSISTANT_STREAM_HEARTBEAT_MS,
  oauthStateTtlSeconds: env.OAUTH_STATE_TTL_SECONDS,
  githubRequestsPerMinute: env.GITHUB_REQUESTS_PER_MINUTE,
  workerConcurrency: env.WORKER_CONCURRENCY,
  runWorkerInApi: env.RUN_WORKER_IN_API,
  analysisMaxFiles: env.ANALYSIS_MAX_FILES,
  analysisMaxFileBytes: env.ANALYSIS_MAX_FILE_BYTES,
  analysisMaxTotalBytes: env.ANALYSIS_MAX_TOTAL_BYTES,
  analysisMaxActiveTasksPerUser: env.ANALYSIS_MAX_ACTIVE_TASKS_PER_USER,
  analysisRequestsPerMinute: env.ANALYSIS_REQUESTS_PER_MINUTE,
  analysisMaxOutputTokens: env.ANALYSIS_MAX_OUTPUT_TOKENS,
  taskQueuePrefix: env.TASK_QUEUE_PREFIX,
}));

export type AppConfig = z.infer<typeof envSchema>;

export class ConfigurationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(
      `Invalid environment configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`,
    );
    this.name = 'ConfigurationError';
    this.issues = issues;
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const result = envSchema.safeParse(env);

  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const variable = issue.path.join('.') || 'environment';
      return `${variable}: ${redactSensitiveValues(issue.message, env)}`;
    });
    throw new ConfigurationError(issues);
  }

  return result.data;
}
