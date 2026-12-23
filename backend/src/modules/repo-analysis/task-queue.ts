import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Job, JobsOptions, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { AppConfigService } from '../../config/app-config.service';

export const REPO_ANALYSIS_QUEUE = 'repo-analysis';
export const REPO_ANALYSIS_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { age: 60 * 60, count: 200 },
  removeOnFail: { age: 24 * 60 * 60 },
};

export interface RepoAnalysisJobData {
  taskRunId: string;
}

export function repoAnalysisJobData(taskRunId: string): RepoAnalysisJobData {
  return { taskRunId };
}

export interface GenericTaskJobData {
  taskRunId: string;
}
export const GMAIL_SYNC_QUEUE = 'gmail-sync';
export function gmailSyncJobData(taskRunId: string): GenericTaskJobData {
  return { taskRunId };
}

export async function queueHealth(queue: Pick<Queue, 'getJobCounts'>): Promise<boolean> {
  try {
    await queue.getJobCounts('waiting', 'active', 'delayed');
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export class TaskQueueService implements OnModuleDestroy {
  readonly queue: Queue<RepoAnalysisJobData>;
  private readonly producerConnection: Redis;
  private readonly workerConnections = new Map<Worker, Redis>();

  constructor(private readonly config: AppConfigService) {
    this.producerConnection = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2_000,
    });
    this.producerConnection.on('error', () => undefined);
    this.queue = new Queue<RepoAnalysisJobData>(REPO_ANALYSIS_QUEUE, {
      connection: this.producerConnection,
      prefix: config.taskQueuePrefix,
      defaultJobOptions: REPO_ANALYSIS_JOB_OPTIONS,
    });
    this.queue.on('error', () => undefined);
  }

  async enqueue(taskRunId: string, force: boolean): Promise<void> {
    await this.queue.add(force ? 'analyze-force' : 'analyze', repoAnalysisJobData(taskRunId), {
      jobId: taskRunId,
    });
  }

  async enqueueTo(
    queueName: string,
    taskRunId: string,
    data: GenericTaskJobData,
    options?: JobsOptions,
  ): Promise<void> {
    const queue = new Queue<GenericTaskJobData>(queueName, {
      connection: this.producerConnection,
      prefix: this.config.taskQueuePrefix,
      defaultJobOptions: options ?? REPO_ANALYSIS_JOB_OPTIONS,
    });
    try {
      await queue.add('run', data, { jobId: taskRunId, ...(options ?? {}) });
    } finally {
      await queue.close().catch(() => undefined);
    }
  }

  createWorker(
    processor: (job: Job<RepoAnalysisJobData>) => Promise<void>,
  ): Worker<RepoAnalysisJobData> {
    return this.createNamedWorker<RepoAnalysisJobData>(REPO_ANALYSIS_QUEUE, processor);
  }

  createNamedWorker<T>(queueName: string, processor: (job: Job<T>) => Promise<void>): Worker<T> {
    const connection = new Redis(this.config.redisUrl, {
      maxRetriesPerRequest: null,
      connectTimeout: 2_000,
    });
    connection.on('error', () => undefined);
    const worker = new Worker<T, void, string>(queueName, async (job: Job<T>) => processor(job), {
      connection,
      prefix: this.config.taskQueuePrefix,
      concurrency: this.config.workerConcurrency,
    });
    this.workerConnections.set(worker, connection);
    worker.on('error', () => undefined);
    return worker;
  }

  async queueHealth(): Promise<boolean> {
    return queueHealth(this.queue);
  }

  async closeWorker(worker: Worker): Promise<void> {
    const connection = this.workerConnections.get(worker);
    this.workerConnections.delete(worker);
    await worker.close();
    if (connection && connection.status !== 'end' && connection.status !== 'wait')
      await connection.quit();
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.workerConnections.keys()].map((worker) => this.closeWorker(worker)));
    await this.queue.close().catch(() => undefined);
    const connection = this.producerConnection;
    if (connection.status !== 'end' && connection.status !== 'wait')
      await connection.quit().catch(() => undefined);
    // quit() can leave a reconnect/FS request pending when Redis is unreachable;
    // disconnect() clears it so short-lived Nest contexts (tests) exit cleanly.
    connection.disconnect();
  }
}
