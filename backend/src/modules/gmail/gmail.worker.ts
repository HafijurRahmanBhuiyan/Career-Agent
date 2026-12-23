import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Worker } from 'bullmq';
import { AppConfigService } from '../../config/app-config.service';
import { GmailProcessor } from './gmail.processor';
import { GMAIL_QUEUE, type GmailSyncJobData } from './gmail.queue';
import { TaskQueueService } from '../repo-analysis/task-queue';

@Injectable()
export class GmailWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GmailWorker.name);
  private worker: Worker<GmailSyncJobData> | null = null;
  constructor(
    private readonly queue: TaskQueueService,
    private readonly processor: GmailProcessor,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.runWorkerInApi) await this.start();
  }
  start(): Promise<void> {
    if (this.worker) return Promise.resolve();
    this.worker = this.queue.createNamedWorker<GmailSyncJobData>(GMAIL_QUEUE, async (job) => {
      await this.processor.process(job);
    });
    this.logger.log(`Worker registered on queue ${GMAIL_QUEUE}`);
    return Promise.resolve();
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
