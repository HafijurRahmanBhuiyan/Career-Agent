import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { requireTestDatabaseUrl } from './test-env';

export default function globalSetup(): void {
  const prismaCli = path.join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');

  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: requireTestDatabaseUrl(),
    },
    stdio: 'inherit',
  });
}
