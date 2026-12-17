import { Injectable, Logger } from '@nestjs/common';
import {
  AiProviderKind,
  OAuthConnectionStatus,
  TaskStatus,
  TaskType,
  type TaskRun,
} from '../../generated/prisma/client';
import { UnrecoverableError, type Job } from 'bullmq';
import { readJsonLimited, safeFetch, SafeHttpError } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { AiService } from '../ai/ai.service';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RepoAnalysisJobData } from './task-queue';
import {
  analysisFailure,
  monotonicProgress,
  progressForStage,
  RepoAnalysisError,
  analysisRetryInstruction,
  analysisValidationLog,
  type WorkerFailureStage,
  workerFailureLog,
} from './analysis-errors';
import {
  classifyGithubBodyFailure,
  classifyGithubHttpResponse,
  type GithubRequestStage,
} from './github-response';
import {
  buildAnalysisMessages,
  decodeBase64Text,
  extractAnalysisSignals,
  extractImportedDependencies,
  filterTreeFiles,
  hasGroundingContent,
  normalizeSourceSample,
  pickAnalysisFiles,
  pickSourceSampleFiles,
  redactSecrets,
  validateAnalysisDetailed,
} from './repo-analysis.helpers';

const MAX_GITHUB_JSON_BYTES = 5 * 1024 * 1024;
const MAX_README_BYTES = 30_000;
const MAX_FILE_JSON_BYTES = 1_000_000;

interface GithubFileResponse {
  size?: unknown;
  encoding?: unknown;
  content?: unknown;
}

@Injectable()
export class RepoAnalysisProcessor {
  private readonly logger = new Logger(RepoAnalysisProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly githubConnections: OAuthConnectionService,
    private readonly ai: AiService,
    private readonly config: AppConfigService,
  ) {}

  async process(job: Job<RepoAnalysisJobData>): Promise<void> {
    const taskRunId = job.data?.taskRunId;
    const attempt = job.attemptsMade + 1;
    const taskId = typeof taskRunId === 'string' ? taskRunId : String(job.id ?? 'unknown');
    let task: TaskRun | null = null;
    let stage: WorkerFailureStage = 'load';
    try {
      if (typeof taskRunId !== 'string') throw new UnrecoverableError('INTERNAL_ERROR');
      task = await this.prisma.taskRun.findUnique({ where: { id: taskRunId } });
      if (!task || task.type !== TaskType.REPO_ANALYSIS || !task.refId) return;
      if (task.status === TaskStatus.SUCCEEDED || task.status === TaskStatus.FAILED) return;

      const startedAt = new Date();
      const progress = monotonicProgress(task.progress, progressForStage('FETCHING'));
      await this.prisma.taskRun.update({
        where: { id: task.id },
        data: {
          status: TaskStatus.RUNNING,
          progress,
          attempts: attempt,
          startedAt: task.startedAt ?? startedAt,
          finishedAt: null,
          errorCode: null,
          updatedAt: startedAt,
        },
      });
      await job.updateProgress(progress);
      await this.runAnalysis(
        task.userId,
        task.refId,
        job.name === 'analyze-force',
        task.id,
        job,
        (nextStage) => {
          stage = nextStage;
        },
      );
      const finishedAt = new Date();
      await this.prisma.taskRun.update({
        where: { id: task.id },
        data: {
          status: TaskStatus.SUCCEEDED,
          progress: progressForStage('DONE'),
          errorCode: null,
          finishedAt,
          updatedAt: finishedAt,
        },
      });
      await job.updateProgress(progressForStage('DONE'));
    } catch (error) {
      const failure = analysisFailure(error);
      const retry = failure.retryable && attempt < (job.opts.attempts ?? 3);
      const updatedAt = new Date();
      this.logger.warn(
        JSON.stringify(
          workerFailureLog({
            taskId,
            repoRowId: task?.refId ?? null,
            stage,
            errorCode: failure.code,
            httpStatus: error instanceof RepoAnalysisError ? error.httpStatus : null,
            attempt,
          }),
        ),
      );
      if (task) {
        const latestTask = await this.prisma.taskRun.findUnique({
          where: { id: task.id },
          select: { progress: true },
        });
        await this.prisma.taskRun.update({
          where: { id: task.id },
          data: {
            status: retry ? TaskStatus.QUEUED : TaskStatus.FAILED,
            progress: monotonicProgress(task.progress, latestTask?.progress ?? task.progress),
            attempts: attempt,
            errorCode: retry ? null : failure.code,
            finishedAt: retry ? null : updatedAt,
            updatedAt,
          },
        });
      }
      if (!failure.retryable) throw new UnrecoverableError(failure.code);
      throw new Error(failure.code);
    }
  }

  private async runAnalysis(
    userId: string,
    repoRowId: string,
    force: boolean,
    taskRunId: string,
    job: Job<RepoAnalysisJobData>,
    setStage: (stage: WorkerFailureStage) => void,
  ): Promise<void> {
    setStage('load');
    const repo = await this.prisma.githubRepo.findFirst({
      where: { id: repoRowId, userId, selected: true },
    });
    if (!repo) throw new RepoAnalysisError('REPO_UNAVAILABLE', false);
    const connection = await this.githubConnections.findGithub(userId);
    if (!connection) throw new RepoAnalysisError('REPO_UNAVAILABLE', false);
    if (connection.status !== OAuthConnectionStatus.ACTIVE)
      throw new RepoAnalysisError('INTEGRATION_REAUTH_REQUIRED', false);

    let accessToken: string;
    try {
      accessToken = this.githubConnections.accessToken(connection);
    } catch {
      await this.githubConnections.markNeedsReauth(userId);
      throw new RepoAnalysisError('INTEGRATION_REAUTH_REQUIRED', false);
    }
    const [owner, repository] = repo.fullName.split('/');
    if (
      !owner ||
      !repository ||
      !/^[A-Za-z0-9_.-]+$/.test(owner) ||
      !/^[A-Za-z0-9_.-]+$/.test(repository)
    )
      throw new RepoAnalysisError('REPO_UNAVAILABLE', false);
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;

    setStage('head');
    const head = await this.githubJson(
      userId,
      'head',
      `${repoPath}/commits?per_page=1`,
      accessToken,
      MAX_GITHUB_JSON_BYTES,
    );
    if (!Array.isArray(head) || typeof head[0] !== 'object' || head[0] === null) {
      throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true);
    }
    const headSha = (head[0] as { sha?: unknown }).sha;
    if (typeof headSha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(headSha))
      throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true);

    const previous = await this.prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } });
    if (!force && previous?.headSha === headSha) return;

    setStage('languages');
    const languagePayload = await this.githubJson(
      userId,
      'languages',
      `${repoPath}/languages`,
      accessToken,
      256_000,
    );
    if (
      languagePayload !== null &&
      (typeof languagePayload !== 'object' || Array.isArray(languagePayload))
    )
      throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true);
    const languageBytes: Record<string, number> = {};
    for (const [name, count] of Object.entries(languagePayload ?? {})) {
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
        languageBytes[name] = count;
    }

    await this.updateProgress(taskRunId, job, 'READING');
    setStage('readme');
    const readmeResult = await this.githubJson(
      userId,
      'readme',
      `${repoPath}/readme?ref=${encodeURIComponent(headSha)}`,
      accessToken,
      Math.min(MAX_FILE_JSON_BYTES, MAX_README_BYTES * 2 + 10_000),
    );
    let readme = '';
    let truncated = false;
    if (readmeResult !== null) {
      const raw = readmeResult as GithubFileResponse;
      if (typeof raw.size === 'number' && raw.size > MAX_README_BYTES) truncated = true;
      else if (raw.encoding === 'base64' && typeof raw.content === 'string') {
        const decoded = decodeBase64Text(raw.content, MAX_README_BYTES);
        if (decoded === null) truncated = true;
        else readme = decoded;
      }
    }

    setStage('tree');
    const treePayload = await this.githubJson(
      userId,
      'tree',
      `${repoPath}/git/trees/${encodeURIComponent(headSha)}?recursive=1`,
      accessToken,
      MAX_GITHUB_JSON_BYTES,
    );
    if (typeof treePayload !== 'object' || treePayload === null || Array.isArray(treePayload))
      throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true);
    const tree = treePayload as { truncated?: unknown; tree?: unknown };
    if (!Array.isArray(tree.tree)) throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true);
    truncated ||= tree.truncated === true;
    const rawTreeFiles = tree.tree.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const item = entry as { path?: unknown; size?: unknown; type?: unknown; mode?: unknown };
      if (typeof item.path !== 'string') return [];
      return [
        {
          path: item.path,
          type: typeof item.type === 'string' ? item.type : undefined,
          mode: typeof item.mode === 'string' ? item.mode : undefined,
          ...(typeof item.size === 'number' ? { size: item.size } : {}),
        },
      ];
    });
    const filteredTree = filterTreeFiles(rawTreeFiles, this.config.analysisMaxFileBytes);
    const treeFiles = filteredTree.files;
    let filesSkipped = filteredTree.filesSkipped;
    truncated ||= filteredTree.truncated;
    const selection = pickAnalysisFiles(
      treeFiles,
      Math.max(0, this.config.analysisMaxFiles - (readme ? 1 : 0)),
      this.config.analysisMaxFileBytes,
      Math.max(0, this.config.analysisMaxTotalBytes - Buffer.byteLength(readme, 'utf8')),
    );
    truncated ||= selection.truncated;
    const selectedPaths = new Set(selection.paths);
    filesSkipped += treeFiles.filter((file) => {
      const name = file.path.split('/').at(-1)?.toLowerCase() ?? '';
      return (
        !selectedPaths.has(file.path) &&
        (name === 'readme' ||
          /^(?:readme)\.[a-z0-9]+$/i.test(name) ||
          [
            'package.json',
            'requirements.txt',
            'pyproject.toml',
            'pipfile',
            'pom.xml',
            'build.gradle',
            'go.mod',
            'cargo.toml',
            'composer.json',
            'gemfile',
            'pubspec.yaml',
            'dockerfile',
            'docker-compose.yml',
            'tsconfig.json',
          ].includes(name) ||
          /^src\/(?:index|main)\.[^/]+$/i.test(file.path) ||
          /^(?:app\.py|main\.go|index\.js)$/i.test(file.path))
      );
    }).length;
    const files: Array<{ path: string; content: string }> = [];
    let totalBytes = 0;
    for (const path of selection.paths) {
      setStage('files');
      const contentPayload = await this.githubJson(
        userId,
        'files',
        `${repoPath}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(headSha)}`,
        accessToken,
        Math.min(MAX_FILE_JSON_BYTES, this.config.analysisMaxFileBytes * 2 + 20_000),
      );
      if (contentPayload === null) {
        filesSkipped += 1;
        truncated = true;
        continue;
      }
      const raw = contentPayload as GithubFileResponse;
      if (
        typeof raw.size !== 'number' ||
        raw.size > this.config.analysisMaxFileBytes ||
        raw.encoding !== 'base64' ||
        typeof raw.content !== 'string' ||
        totalBytes + raw.size > this.config.analysisMaxTotalBytes
      ) {
        filesSkipped += 1;
        truncated = true;
        continue;
      }
      const content = decodeBase64Text(raw.content, this.config.analysisMaxFileBytes);
      if (content === null) {
        filesSkipped += 1;
        truncated = true;
        continue;
      }
      totalBytes += Buffer.byteLength(content, 'utf8');
      files.push({ path, content: redactSecrets(content) });
    }
    let sourceSampleOnly = false;
    if (!readme.trim() && !hasGroundingContent(readme, files)) {
      const sampleFileBytes = Math.min(this.config.analysisMaxFileBytes, 20_000);
      let sampleTotalBytes = Math.min(
        60_000,
        Math.max(0, this.config.analysisMaxTotalBytes - totalBytes),
      );
      const alreadyRead = new Set(files.map((file) => file.path));
      const sampleSelection = pickSourceSampleFiles(
        treeFiles.filter((file) => !alreadyRead.has(file.path)),
        this.config.analysisMaxFileBytes,
        sampleTotalBytes,
      );
      for (const path of sampleSelection.paths) {
        setStage('files');
        const contentPayload = await this.githubJson(
          userId,
          'files',
          `${repoPath}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(headSha)}`,
          accessToken,
          Math.min(MAX_FILE_JSON_BYTES, sampleFileBytes * 2 + 20_000),
        );
        if (contentPayload === null) {
          filesSkipped += 1;
          continue;
        }
        const raw = contentPayload as GithubFileResponse;
        if (
          typeof raw.size !== 'number' ||
          raw.size > sampleFileBytes ||
          raw.encoding !== 'base64' ||
          typeof raw.content !== 'string' ||
          totalBytes + raw.size > this.config.analysisMaxTotalBytes ||
          raw.size > sampleTotalBytes
        ) {
          filesSkipped += 1;
          continue;
        }
        const decoded = decodeBase64Text(raw.content, sampleFileBytes);
        if (decoded === null) {
          filesSkipped += 1;
          continue;
        }
        const sample = normalizeSourceSample(path, decoded, sampleFileBytes);
        if (!sample) {
          filesSkipped += 1;
          continue;
        }
        totalBytes += Buffer.byteLength(decoded, 'utf8');
        files.push({ path, content: sample });
        sampleTotalBytes -= raw.size;
        sourceSampleOnly = true;
      }
      if (sourceSampleOnly) truncated = true;
    }
    readme = redactSecrets(readme);
    const signals = extractAnalysisSignals(
      languageBytes,
      files,
      readme,
      treeFiles.map((file) => file.path),
    );
    if (sourceSampleOnly) {
      signals.dependencies = [
        ...new Set([...signals.dependencies, ...extractImportedDependencies(files)]),
      ].sort((left, right) => left.localeCompare(right));
    }
    const source = `${repo.fullName}\n${JSON.stringify(signals)}\n${readme}\n${files.map((file) => `${file.path}\n${file.content}`).join('\n')}`;
    if (!hasGroundingContent(readme, files) && !sourceSampleOnly)
      throw new RepoAnalysisError('INSUFFICIENT_CONTENT', false);
    setStage('ai');
    await this.updateProgress(taskRunId, job, 'ANALYZING');
    const baseMessages = buildAnalysisMessages({
      repoName: repo.fullName,
      readme,
      files,
      signals,
      sourceSampleOnly,
    });
    let requestMessages = baseMessages;
    let result = null;
    let providerKind: AiProviderKind | null = null;
    let model = '';
    for (let attempt = 0; attempt < 2 && result === null; attempt += 1) {
      const response = await this.ai.generate(userId, {
        feature: 'repo-analysis',
        messages: requestMessages,
        temperature: 0.2,
        maxTokens: this.config.analysisMaxOutputTokens,
        timeoutMs: this.config.aiBatchRequestTimeoutMs,
        totalTimeoutMs: this.config.aiBatchTotalTimeoutMs,
        reasoningEffort: 'low',
      });
      const validation = validateAnalysisDetailed(response.text, signals, source);
      const finishReason = response.finishReason?.toLowerCase();
      const truncated = finishReason === 'length' || finishReason === 'max_tokens';
      const reason = validation.reason ?? (truncated ? 'schema_mismatch' : null);
      if (reason !== null) {
        this.logger.warn(
          JSON.stringify(
            analysisValidationLog({
              taskId: taskRunId,
              repoRowId,
              stage: 'ai',
              reason,
              finishReason: response.finishReason ?? null,
              outputTokens: response.outputTokens ?? null,
              attempt: attempt + 1,
            }),
          ),
        );
      }
      if (truncated || validation.result === null) {
        const instruction =
          reason === null ? null : analysisRetryInstruction(reason, response.finishReason);
        if (attempt === 0 && instruction !== null) {
          requestMessages = baseMessages.map((message) => ({ ...message }));
          const userIndex = requestMessages.map((message) => message.role).lastIndexOf('user');
          if (userIndex >= 0) {
            const userMessage = requestMessages[userIndex];
            if (userMessage) userMessage.content = `${userMessage.content}\n\n${instruction}`;
          }
        }
        if (attempt === 0 && instruction === null) break;
        continue;
      }
      result = validation.result;
      providerKind = response.providerKind;
      model = response.model;
    }
    if (!result || !providerKind) throw new RepoAnalysisError('AI_INVALID_RESPONSE', false);

    setStage('save');
    await this.updateProgress(taskRunId, job, 'SAVING');
    const analyzedAt = new Date();
    await this.prisma.repoAnalysis.upsert({
      where: { repoId: repo.id },
      create: {
        userId,
        repoId: repo.id,
        headSha,
        result: {
          ...result,
          filesSkipped,
          ...(sourceSampleOnly ? { sourceSampleOnly: true } : {}),
        },
        languages: signals.languages,
        providerKind,
        model,
        filesRead: files.length + (readme ? 1 : 0),
        truncated,
        analyzedAt,
      },
      update: {
        headSha,
        result: {
          ...result,
          filesSkipped,
          ...(sourceSampleOnly ? { sourceSampleOnly: true } : {}),
        },
        languages: signals.languages,
        providerKind,
        model,
        filesRead: files.length + (readme ? 1 : 0),
        truncated,
        analyzedAt,
        updatedAt: analyzedAt,
      },
    });
  }

  private async updateProgress(
    taskRunId: string,
    job: Job<RepoAnalysisJobData>,
    stage: 'READING' | 'ANALYZING' | 'SAVING',
  ): Promise<void> {
    const current = await this.prisma.taskRun.findUnique({
      where: { id: taskRunId },
      select: { progress: true },
    });
    const progress = monotonicProgress(current?.progress ?? 0, progressForStage(stage));
    const now = new Date();
    await this.prisma.taskRun.update({
      where: { id: taskRunId },
      data: { progress, updatedAt: now },
    });
    await job.updateProgress(progress);
  }

  private async githubJson(
    userId: string,
    stage: GithubRequestStage,
    path: string,
    token: string,
    maxBytes: number,
  ): Promise<unknown> {
    const base = this.config.githubApiBaseUrl.endsWith('/')
      ? this.config.githubApiBaseUrl
      : `${this.config.githubApiBaseUrl}/`;
    const url = new URL(path.replace(/^\//, ''), base);
    if (
      url.username ||
      url.password ||
      (this.config.nodeEnv === 'production' &&
        (url.protocol !== 'https:' || url.hostname !== 'api.github.com'))
    )
      throw new RepoAnalysisError('REPO_UNAVAILABLE', false);
    let response: Response;
    try {
      response = await safeFetch(
        url,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'User-Agent': 'CareerAgent/1.0',
            'X-GitHub-Api-Version': '2026-03-10',
          },
        },
        this.config.jobsProviderTimeoutMs,
        'manual',
      );
    } catch (error) {
      throw new RepoAnalysisError('UPSTREAM_UNAVAILABLE', error instanceof SafeHttpError);
    }
    if (!response.ok) {
      const classification = classifyGithubHttpResponse(stage, response.status, response.headers);
      if (classification.action === 'skip') return null;
      if (classification.code === 'INTEGRATION_REAUTH_REQUIRED')
        await this.githubConnections.markNeedsReauth(userId);
      throw new RepoAnalysisError(classification.code, classification.retryable, response.status);
    }
    try {
      return await readJsonLimited(response, maxBytes);
    } catch (error) {
      const classification = classifyGithubBodyFailure(
        stage,
        error instanceof SafeHttpError ? error.code : 'NETWORK',
      );
      if (classification.action === 'skip') return null;
      throw new RepoAnalysisError(classification.code, classification.retryable);
    }
  }
}
