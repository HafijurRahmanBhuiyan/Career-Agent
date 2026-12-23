import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { RepoAnalysisWorker } from './modules/repo-analysis/repo-analysis.worker';
import { GmailWorker } from './modules/gmail/gmail.worker';

async function bootstrapWorker(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.flushLogs();
  const worker = app.get(RepoAnalysisWorker);
  const gmail = app.get(GmailWorker);
  await worker.start();
  logger.log('Repository analysis worker started.');
  await gmail.start();
  logger.log('gmail-sync worker started.');
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await Promise.allSettled([worker.stop(), gmail.stop()]);
    await app.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

void bootstrapWorker().catch(() => {
  process.stderr.write('Repository analysis worker failed to start.\n');
  process.exitCode = 1;
});
