import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { CvModule } from '../cv/cv.module';
import { GmailModule } from '../gmail/gmail.module';
import { JobsModule } from '../jobs/jobs.module';
import { LinkedInModule } from '../linkedin/linkedin.module';
import { ProfileModule } from '../profile/profile.module';
import { RepoAnalysisModule } from '../repo-analysis/repo-analysis.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantGraphService } from './graph/assistant-graph.service';
import { AssistantToolsService } from './tools/assistant-tools.service';

@Module({
  imports: [
    AuthModule,
    AiModule,
    ProfileModule,
    CvModule,
    JobsModule,
    RepoAnalysisModule,
    LinkedInModule,
    GmailModule,
  ],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantGraphService, AssistantToolsService],
})
export class AssistantModule {}
