-- Creates the test database used by backend integration and e2e tests.
-- NOTE: Scripts in /docker-entrypoint-initdb.d run only when the Postgres data
-- volume is first initialized. If you need to recreate this database on an
-- existing volume, run: npm run infra:reset (this deletes local data volumes).

SELECT 'CREATE DATABASE career_agent_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'career_agent_test')\gexec
