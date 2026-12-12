import { Module } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { AuthModule } from '../auth/auth.module';
import { SecretsModule } from '../secrets/secrets.module';
import { AiController } from './ai.controller';
import { AiProviderConfigService } from './ai-provider-config.service';
import { AiService } from './ai.service';
import { AiNetworkService } from './net/ai-network.service';
import { LlmProviderFactory } from './providers/llm-provider';

@Module({
  imports: [AuthModule, SecretsModule],
  controllers: [AiController],
  providers: [
    AiProviderConfigService,
    AiService,
    {
      provide: AiNetworkService,
      useFactory: (config: AppConfigService) => new AiNetworkService(config),
      inject: [AppConfigService],
    },
    {
      provide: LlmProviderFactory,
      useFactory: (network: AiNetworkService) => new LlmProviderFactory(network),
      inject: [AiNetworkService],
    },
  ],
  exports: [AiService],
})
export class AiModule {}
