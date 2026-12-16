import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Worker } from 'bullmq';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { sweepStaleRunningTasks } from './analysis-errors';
import { RepoAnalysisProcessor } from './repo-analysis.processor';
import { TaskQueueService, type RepoAnalysisJobData } from './task-queue';

@Injectable()
export class RepoAnalysisWorker implements OnModuleInit, OnModuleDestroy {
  private worker: Worker<RepoAnalysisJobData> | null = null;

  constructor(
    private readonly queue: TaskQueueService,
    private readonly processor: RepoAnalysisProcessor,
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.runWorkerInApi) await this.start();
  }

  async start(): Promise<void> {
    if (this.worker) return;
    await sweepStaleRunningTasks(this.prisma, this.queue.queue);
    const worker = this.queue.createWorker((job) => this.processor.process(job));
    this.worker = worker;
  }

  async stop(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    await this.queue.closeWorker(worker);
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }
}
