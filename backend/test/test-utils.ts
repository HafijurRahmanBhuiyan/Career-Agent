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
