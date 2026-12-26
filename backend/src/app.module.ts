import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigModule } from './config/config.module';
import { AppConfigService } from './config/app-config.service';
import { createPinoHttpOptions } from './common/logging';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { ProfileModule } from './modules/profile/profile.module';
import { CvModule } from './modules/cv/cv.module';
import { AiModule } from './modules/ai/ai.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { RepoAnalysisModule } from './modules/repo-analysis/repo-analysis.module';
import { TaskQueueModule } from './modules/repo-analysis/task-queue.module';
import { LinkedInModule } from './modules/linkedin/linkedin.module';
import { GmailModule } from './modules/gmail/gmail.module';
import { AssistantModule } from './modules/assistant/assistant.module';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: createPinoHttpOptions(config.config),
      }),
    }),
    PrismaModule,
    RedisModule,
    AuthModule,
    HealthModule,
    ProfileModule,
    CvModule,
    AiModule,
    JobsModule,
    IntegrationsModule,
    TaskQueueModule,
    RepoAnalysisModule,
    LinkedInModule,
    GmailModule,
    AssistantModule,
  ],
})
export class AppModule {}
