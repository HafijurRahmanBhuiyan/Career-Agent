import { Injectable } from '@nestjs/common';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { uuidv7 } from '../../common/uuidv7';
import { AppConfigService } from '../../config/app-config.service';
import { TaskStatus, TaskType } from '../../generated/prisma/client';
import { AiService } from '../ai/ai.service';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StartRepoAnalysisDto } from './dto/repo-analysis.dto';
import { TaskQueueService } from './task-queue';

const ACTIVE_STATUSES = [TaskStatus.QUEUED, TaskStatus.RUNNING];

function apiError(status: number, code: ApiErrorCode, message: string): ApiErrorException {
  return new ApiErrorException(status, code, message);
}

@Injectable()
export class RepoAnalysisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly githubConnections: OAuthConnectionService,
    private readonly ai: AiService,
    private readonly queue: TaskQueueService,
    private readonly limiter: FixedWindowLimiter,
    private readonly config: AppConfigService,
  ) {}

  async start(userId: string, input: StartRepoAnalysisDto) {
    this.limiter.consume(
      `repo-analysis:${userId}`,
      this.config.analysisRequestsPerMinute,
      60_000,
      () => {
        throw apiError(429, ApiErrorCode.RATE_LIMITED, 'Too many analysis requests');
      },
    );
    const connection = await this.githubConnections.findGithub(userId);
    if (!connection)
      throw apiError(409, ApiErrorCode.INTEGRATION_NOT_CONNECTED, 'Connect GitHub first');
    if (connection.status !== 'ACTIVE')
      throw apiError(409, ApiErrorCode.INTEGRATION_REAUTH_REQUIRED, 'Reconnect GitHub to continue');
    if (!(await this.ai.hasUsableProvider(userId)))
      throw apiError(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Configure an AI provider first');

    const selectedRepos = await this.prisma.githubRepo.findMany({
      where: {
        userId,
        ...(input.repoIds ? {} : { selected: true }),
        ...(input.repoIds ? { githubRepoId: { in: input.repoIds.map((id) => BigInt(id)) } } : {}),
      },
      select: { id: true, githubRepoId: true },
      orderBy: [{ fullName: 'asc' }],
    });
    if (input.repoIds && selectedRepos.length !== new Set(input.repoIds).size)
      throw apiError(404, ApiErrorCode.NOT_FOUND, 'Repository not found');
    if (selectedRepos.length === 0)
      throw apiError(422, ApiErrorCode.VALIDATION_ERROR, 'Select at least one repository');

    const entries = await this.prisma.$transaction(async (tx) => {
      const lockKey = `repo-analysis:${userId}`;
      await tx.$queryRaw`
        WITH acquired AS MATERIALIZED (
          SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))
        )
        SELECT 1 FROM acquired
      `;
      let activeCount = await tx.taskRun.count({
        where: { userId, status: { in: ACTIVE_STATUSES } },
      });
      const tasks: Array<{
        id: string;
        repoId: string;
        status: TaskStatus;
        shouldEnqueue: boolean;
        force: boolean;
      }> = [];
      for (const repo of selectedRepos) {
        const active = await tx.taskRun.findFirst({
          where: {
            userId,
            type: TaskType.REPO_ANALYSIS,
            refId: repo.id,
            status: { in: ACTIVE_STATUSES },
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, status: true },
        });
        if (active) {
          tasks.push({
            id: active.id,
            repoId: repo.githubRepoId.toString(),
            status: active.status,
            shouldEnqueue: active.status === TaskStatus.QUEUED,
            force: false,
          });
          continue;
        }
        if (activeCount >= this.config.analysisMaxActiveTasksPerUser)
          throw apiError(422, ApiErrorCode.LIMIT_REACHED, 'Analysis task limit reached');
        const id = uuidv7();
        const created = await tx.taskRun.create({
          data: {
            id,
            userId,
            type: TaskType.REPO_ANALYSIS,
            status: TaskStatus.QUEUED,
            progress: 0,
            refId: repo.id,
          },
          select: { id: true, status: true },
        });
        activeCount += 1;
        tasks.push({
          id: created.id,
          repoId: repo.githubRepoId.toString(),
          status: created.status,
          shouldEnqueue: true,
          force: input.force === true,
        });
      }
      return tasks;
    });

    for (const task of entries) {
      if (!task.shouldEnqueue) continue;
      try {
        await this.queue.enqueue(task.id, task.force);
      } catch {
        const now = new Date();
        await this.prisma.taskRun.updateMany({
          where: { id: task.id, userId, status: TaskStatus.QUEUED },
          data: {
            status: TaskStatus.FAILED,
            errorCode: 'UPSTREAM_UNAVAILABLE',
            finishedAt: now,
            updatedAt: now,
          },
        });
        throw apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'Analysis queue is unavailable');
      }
    }
    return { tasks: entries.map(({ id, repoId, status }) => ({ id, repoId, status })) };
  }

  async getTask(userId: string, id: string) {
    const task = await this.prisma.taskRun.findFirst({ where: { id, userId } });
    if (!task) throw apiError(404, ApiErrorCode.NOT_FOUND, 'Task not found');
    const queueAvailable = await this.queue.queueHealth();
    return {
      id: task.id,
      type: task.type,
      status: task.status,
      progress: task.progress,
      errorCode: task.errorCode,
      attempts: task.attempts,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      queueAvailable,
    };
  }

  async list(userId: string) {
    const repos = await this.prisma.githubRepo.findMany({
      where: { userId, selected: true },
      orderBy: { fullName: 'asc' },
      select: { id: true, githubRepoId: true, fullName: true, htmlUrl: true },
    });
    if (repos.length === 0) return { items: [] };
    const ids = repos.map((repo) => repo.id);
    const [analyses, tasks] = await Promise.all([
      this.prisma.repoAnalysis.findMany({ where: { userId, repoId: { in: ids } } }),
      this.prisma.taskRun.findMany({
        where: { userId, type: TaskType.REPO_ANALYSIS, refId: { in: ids } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const analysisByRepo = new Map(analyses.map((analysis) => [analysis.repoId, analysis]));
    const taskByRepo = new Map<string, (typeof tasks)[number]>();
    for (const task of tasks)
      if (task.refId && !taskByRepo.has(task.refId)) taskByRepo.set(task.refId, task);
    return {
      items: repos.map((repo) => {
        const analysis = analysisByRepo.get(repo.id);
        const task = taskByRepo.get(repo.id);
        return {
          repoId: repo.githubRepoId.toString(),
          fullName: repo.fullName,
          htmlUrl: repo.htmlUrl,
          analysis: analysis
            ? {
                ...(analysis.result as Record<string, unknown>),
                languages: analysis.languages,
                headSha: analysis.headSha,
                analyzedAt: analysis.analyzedAt,
                truncated: analysis.truncated,
                providerKind: analysis.providerKind,
                model: analysis.model,
              }
            : null,
          task: task
            ? {
                id: task.id,
                status: task.status,
                progress: task.progress,
                errorCode: task.errorCode,
                attempts: task.attempts,
              }
            : null,
        };
      }),
    };
  }
}
