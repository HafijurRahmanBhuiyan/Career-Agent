import { Test } from '@nestjs/testing';
import { AppModule } from '../../app.module';
import { RepoAnalysisWorker } from '../repo-analysis/repo-analysis.worker';
import { GmailApiService } from './gmail-api.service';
import { GmailInboxController } from './inbox.controller';
import { GmailInboxService } from './inbox.service';
import { GmailIntegrationController } from './gmail.controller';
import { GmailProcessor } from './gmail.processor';
import { GmailService } from './gmail.service';
import { GmailTokenService } from './gmail-token.service';
import { GmailWorker } from './gmail.worker';

/**
 * Compiles the exact module graph used by both entrypoints (main.ts and
 * worker.ts). Nest resolves constructor dependencies during compile(), so a
 * missing module import - such as EncryptionService in GmailTokenService -
 * fails this unit test instead of failing at runtime. No lifecycle hooks run,
 * so no workers are started and no outbound network calls are made.
 */
describe('Gmail dependency injection', () => {
  it('resolves every Gmail provider and controller in the full AppModule', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      expect(moduleRef.get(GmailService)).toBeInstanceOf(GmailService);
      expect(moduleRef.get(GmailTokenService)).toBeInstanceOf(GmailTokenService);
      expect(moduleRef.get(GmailApiService)).toBeInstanceOf(GmailApiService);
      expect(moduleRef.get(GmailProcessor)).toBeInstanceOf(GmailProcessor);
      expect(moduleRef.get(GmailInboxService)).toBeInstanceOf(GmailInboxService);
      expect(moduleRef.get(GmailIntegrationController)).toBeInstanceOf(GmailIntegrationController);
      expect(moduleRef.get(GmailInboxController)).toBeInstanceOf(GmailInboxController);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves the workers used by the worker entrypoint', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      expect(moduleRef.get(GmailWorker)).toBeInstanceOf(GmailWorker);
      expect(moduleRef.get(RepoAnalysisWorker)).toBeInstanceOf(RepoAnalysisWorker);
    } finally {
      await moduleRef.close();
    }
  });
});
