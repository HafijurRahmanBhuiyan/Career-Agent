import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SecretsModule } from '../secrets/secrets.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LinkedInController } from './linkedin.controller';
import { LinkedInIntegrationController } from './linkedin-integration.controller';
import { LinkedInService } from './linkedin.service';
import { LinkedInIntegrationService } from './linkedin-integration.service';

@Module({
  imports: [AuthModule, SecretsModule, IntegrationsModule],
  controllers: [LinkedInController, LinkedInIntegrationController],
  providers: [LinkedInService, LinkedInIntegrationService],
})
export class LinkedInModule {}
