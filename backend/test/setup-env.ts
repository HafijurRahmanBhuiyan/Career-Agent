import { requireTestDatabaseUrl } from './test-env';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.DATABASE_URL = requireTestDatabaseUrl();
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.GOOGLE_CLIENT_ID ??= 'career-agent-client-id-e2e';
