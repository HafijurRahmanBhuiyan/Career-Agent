import 'reflect-metadata';
import { Logger } from 'nestjs-pino';
import { createApplication } from './app.setup';
import { ConfigurationError, loadConfig } from './config/config.schema';

function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

async function bootstrap(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);

  const app = await createApplication(config);
  await app.listen(config.port, config.host);

  app.get(Logger).log(`API listening on http://${config.host}:${config.port}`, 'Bootstrap');
}

void bootstrap().catch((error: unknown) => {
  if (error instanceof ConfigurationError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    process.stderr.write(
      `Failed to start application: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    if (error instanceof Error && error.stack !== undefined) {
      process.stderr.write(`${error.stack}\n`);
    }
  }
  process.exitCode = 1;
});
