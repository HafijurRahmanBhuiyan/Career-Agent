import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JobsController } from './jobs.controller';
import { JobProviders } from './job-providers';
import { JobsService } from './jobs.service';

@Module({
  imports: [AuthModule],
  controllers: [JobsController],
  providers: [JobsService, JobProviders],
  exports: [JobsService],
})
export class JobsModule {}
