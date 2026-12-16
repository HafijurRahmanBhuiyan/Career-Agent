import { Global, Module } from '@nestjs/common';
import { TaskQueueService } from './task-queue';

@Global()
@Module({ providers: [TaskQueueService], exports: [TaskQueueService] })
export class TaskQueueModule {}
