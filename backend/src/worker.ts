import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { RepoAnalysisWorker } from './modules/repo-analysis/repo-analysis.worker';

async function bootstrapWorker(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  const worker = app.get(RepoAnalysisWorker);
  await worker.start();
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await worker.stop();
    await app.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

void bootstrapWorker().catch(() => {
  process.stderr.write('Repository analysis worker failed to start.\n');
  process.exitCode = 1;
});
