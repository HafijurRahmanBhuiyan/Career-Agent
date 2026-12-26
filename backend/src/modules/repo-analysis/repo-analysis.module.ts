import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { RepoAnalysisController } from './repo-analysis.controller';
import { RepoAnalysisProcessor } from './repo-analysis.processor';
import { RepoAnalysisService } from './repo-analysis.service';
import { RepoAnalysisWorker } from './repo-analysis.worker';
import { TaskQueueModule } from './task-queue.module';
import { TasksController } from './tasks.controller';

@Module({
  imports: [AuthModule, AiModule, IntegrationsModule, TaskQueueModule],
  controllers: [RepoAnalysisController, TasksController],
  providers: [RepoAnalysisService, RepoAnalysisProcessor, RepoAnalysisWorker],
  exports: [RepoAnalysisWorker, RepoAnalysisService],
})
export class RepoAnalysisModule {}
