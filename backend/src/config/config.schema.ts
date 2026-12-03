import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const NODE_ENVS = ['development', 'test', 'production'] as const;
const POSTGRES_PROTOCOLS = ['postgresql:', 'postgres:'] as const;
const REDIS_PROTOCOLS = ['redis:', 'rediss:'] as const;
const SENSITIVE_ENV_KEYS = [
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'REDIS_URL',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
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
  })
  .superRefine((env, ctx) => {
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
