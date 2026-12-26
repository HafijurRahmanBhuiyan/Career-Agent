import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { SecretsModule } from '../secrets/secrets.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { TaskQueueModule } from '../repo-analysis/task-queue.module';
import { GmailIntegrationController } from './gmail.controller';
import { GmailInboxController } from './inbox.controller';
import { GmailService } from './gmail.service';
import { GmailTokenService } from './gmail-token.service';
import { GmailApiService } from './gmail-api.service';
import { GmailProcessor } from './gmail.processor';
import { GmailWorker } from './gmail.worker';
import { GmailInboxService } from './inbox.service';

@Module({
  imports: [AuthModule, AiModule, SecretsModule, IntegrationsModule, TaskQueueModule],
  controllers: [GmailIntegrationController, GmailInboxController],
  providers: [
    GmailService,
    GmailTokenService,
    GmailApiService,
    GmailProcessor,
    GmailWorker,
    GmailInboxService,
  ],
  exports: [GmailWorker, GmailInboxService],
})
export class GmailModule {}
