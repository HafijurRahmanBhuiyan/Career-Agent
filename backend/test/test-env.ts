import { config as loadDotEnv } from 'dotenv';

loadDotEnv({ quiet: true });

export function requireTestDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL;

  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('TEST_DATABASE_URL is required for backend tests');
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(new URL(value).pathname.replace(/^\//, ''));
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL connection URL');
  }

  if (!databaseName.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must point to a database whose name ends with _test');
  }

  return value;
}
