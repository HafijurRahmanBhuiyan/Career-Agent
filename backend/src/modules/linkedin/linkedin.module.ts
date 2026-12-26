import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SecretsModule } from '../secrets/secrets.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { AiModule } from '../ai/ai.module';
import { LinkedInController } from './linkedin.controller';
import { LinkedInSourcesController } from './linkedin.controller';
import { LinkedInIntegrationController } from './linkedin-integration.controller';
import { LinkedInService } from './linkedin.service';
import { LinkedInIntegrationService } from './linkedin-integration.service';

@Module({
  imports: [AuthModule, SecretsModule, IntegrationsModule, AiModule],
  controllers: [LinkedInController, LinkedInSourcesController, LinkedInIntegrationController],
  providers: [LinkedInService, LinkedInIntegrationService],
  exports: [LinkedInService],
})
export class LinkedInModule {}
