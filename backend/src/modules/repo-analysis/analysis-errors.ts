import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import type { AnalysisValidationReason } from './repo-analysis.helpers';

export type AnalysisFailureCode =
  | 'INTEGRATION_REAUTH_REQUIRED'
  | 'REPO_UNAVAILABLE'
  | 'REPO_EMPTY'
  | 'INSUFFICIENT_CONTENT'
  | 'AI_NOT_CONFIGURED'
  | 'AI_LIMIT_REACHED'
  | 'AI_UNAVAILABLE'
  | 'AI_INVALID_RESPONSE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class RepoAnalysisError extends Error {
  constructor(
    readonly code: AnalysisFailureCode,
    readonly retryable: boolean,
    readonly httpStatus: number | null = null,
  ) {
    super(code);
    this.name = 'RepoAnalysisError';
  }
}

const FAILURE_CODES = new Set<AnalysisFailureCode>([
  'INTEGRATION_REAUTH_REQUIRED',
  'REPO_UNAVAILABLE',
  'REPO_EMPTY',
  'INSUFFICIENT_CONTENT',
  'AI_NOT_CONFIGURED',
  'AI_LIMIT_REACHED',
  'AI_UNAVAILABLE',
  'AI_INVALID_RESPONSE',
  'UPSTREAM_UNAVAILABLE',
  'INTERNAL_ERROR',
]);

export function analysisFailure(error: unknown): { code: AnalysisFailureCode; retryable: boolean } {
  if (error instanceof RepoAnalysisError) return { code: error.code, retryable: error.retryable };
  if (error instanceof Error && FAILURE_CODES.has(error.message as AnalysisFailureCode)) {
    const code = error.message as AnalysisFailureCode;
    return { code, retryable: code === 'AI_UNAVAILABLE' || code === 'UPSTREAM_UNAVAILABLE' };
  }
  if (error instanceof ApiErrorException) {
    if (error.code === ApiErrorCode.AI_NOT_CONFIGURED)
      return { code: 'AI_NOT_CONFIGURED', retryable: false };
    if (error.code === ApiErrorCode.AI_LIMIT_REACHED)
      return { code: 'AI_LIMIT_REACHED', retryable: false };
    if (error.code === ApiErrorCode.RATE_LIMITED)
      return { code: 'AI_UNAVAILABLE', retryable: true };
    if (error.code === ApiErrorCode.AI_UNAVAILABLE)
      return { code: 'AI_UNAVAILABLE', retryable: true };
    if (error.code === ApiErrorCode.INTEGRATION_REAUTH_REQUIRED)
      return { code: 'INTEGRATION_REAUTH_REQUIRED', retryable: false };
  }
  return { code: 'INTERNAL_ERROR', retryable: false };
}

export function progressForStage(
  stage: 'FETCHING' | 'READING' | 'ANALYZING' | 'SAVING' | 'DONE',
): number {
  return { FETCHING: 10, READING: 30, ANALYZING: 60, SAVING: 90, DONE: 100 }[stage];
}

export function monotonicProgress(existing: number, next: number): number {
  return Math.max(existing, next);
}

export type WorkerFailureStage =
  'load' | 'head' | 'languages' | 'readme' | 'tree' | 'files' | 'ai' | 'save';

export interface WorkerFailureLog {
  taskId: string;
  repoRowId: string | null;
  stage: WorkerFailureStage;
  errorCode: AnalysisFailureCode;
  httpStatus: number | null;
  attempt: number;
}

export function workerFailureLog(input: WorkerFailureLog): WorkerFailureLog {
  return {
    taskId: input.taskId,
    repoRowId: input.repoRowId,
    stage: input.stage,
    errorCode: input.errorCode,
    httpStatus: input.httpStatus,
    attempt: input.attempt,
  };
}

export interface AnalysisValidationLog {
  taskId: string;
  repoRowId: string;
  stage: 'ai';
  reason: AnalysisValidationReason;
  finishReason: string | null;
  outputTokens: number | null;
  attempt: number;
}

export function analysisValidationLog(input: AnalysisValidationLog): AnalysisValidationLog {
  return {
    taskId: input.taskId,
    repoRowId: input.repoRowId,
    stage: 'ai',
    reason: input.reason,
    finishReason: input.finishReason,
    outputTokens: input.outputTokens,
    attempt: input.attempt,
  };
}

export function analysisRetryInstruction(
  reason: AnalysisValidationReason,
  finishReason?: string,
): string | null {
  const normalizedFinishReason = finishReason?.toLowerCase();
  if (normalizedFinishReason === 'length' || normalizedFinishReason === 'max_tokens')
    return 'Your previous reply was cut off. Reply again with the complete JSON object only. Keep every field short.';
  if (reason === 'invalid_json' || reason === 'schema_mismatch')
    return 'Your previous reply was not a valid JSON object. Reply with exactly one JSON object and nothing else.';
  return null;
}

export interface StaleTaskStore {
  taskRun: {
    findMany(args: unknown): Promise<Array<{ id: string }>>;
    updateMany(args: unknown): Promise<unknown>;
  };
}

export interface QueueJobLookup {
  getJob(id: string): Promise<object | null | undefined>;
}

export async function sweepStaleRunningTasks(
  prisma: StaleTaskStore,
  queue: QueueJobLookup,
  now = new Date(),
): Promise<number> {
  const tasks = await prisma.taskRun.findMany({
    where: { status: 'RUNNING' },
    select: { id: true },
  });
  let swept = 0;
  for (const task of tasks) {
    if (await queue.getJob(task.id)) continue;
    const result = await prisma.taskRun.updateMany({
      where: { id: task.id, status: 'RUNNING' },
      data: { status: 'FAILED', errorCode: 'INTERNAL_ERROR', finishedAt: now, updatedAt: now },
    });
    if (typeof result === 'object' && result !== null && 'count' in result && result.count === 1)
      swept += 1;
  }
  return swept;
}
