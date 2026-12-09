import { Type } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApplication } from '../src/app.setup';
import { AppConfig, loadConfig } from '../src/config/config.schema';
import { PrismaService } from '../src/prisma/prisma.service';
import { TestAppModule } from './test-app.module';

export interface TestApplication {
  app: NestFastifyApplication;
  config: AppConfig;
}

export interface CapturedStdout {
  logs: string[];
  restore(): void;
}

export function captureStdout(): CapturedStdout {
  const logs: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  const captureWrite = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void,
  ): boolean => {
    logs.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    if (typeof encoding === 'function') encoding();
    else callback?.();
    return true;
  }) as typeof process.stdout.write;
  let restored = false;
  process.stdout.write = captureWrite;
  return {
    logs,
    restore() {
      if (restored) return;
      process.stdout.write = originalWrite;
      restored = true;
    },
  };
}

export async function createTestApp(
  overrides: Record<string, string | undefined> = {},
  module: Type<unknown> = TestAppModule,
): Promise<TestApplication> {
  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    ...overrides,
  });

  const app = await createApplication(config, module);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return { app, config };
}

export async function resetAuthDatabase(prisma: PrismaService): Promise<void> {
  await prisma.auditLog.deleteMany({});
  await prisma.session.deleteMany({});
  await prisma.user.deleteMany({});
}
