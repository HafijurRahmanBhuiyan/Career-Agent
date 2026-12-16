import { ApiErrorCode } from '../../common/error-codes';
import { ApiErrorException } from '../../common/api-error.exception';
import {
  analysisFailure,
  analysisRetryInstruction,
  analysisValidationLog,
  monotonicProgress,
  progressForStage,
  RepoAnalysisError,
  sweepStaleRunningTasks,
  workerFailureLog,
} from './analysis-errors';

describe('repository analysis task helpers', () => {
  it('classifies transient and permanent failures without provider text', () => {
    expect(analysisFailure(new RepoAnalysisError('UPSTREAM_UNAVAILABLE', true))).toEqual({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    expect(analysisFailure(new RepoAnalysisError('REPO_UNAVAILABLE', false))).toEqual({
      code: 'REPO_UNAVAILABLE',
      retryable: false,
    });
    expect(
      analysisFailure(new ApiErrorException(503, ApiErrorCode.AI_UNAVAILABLE, 'private text')),
    ).toEqual({ code: 'AI_UNAVAILABLE', retryable: true });
    expect(
      analysisFailure(new ApiErrorException(422, ApiErrorCode.AI_NOT_CONFIGURED, 'private text')),
    ).toEqual({ code: 'AI_NOT_CONFIGURED', retryable: false });
    expect(
      analysisFailure(new ApiErrorException(429, ApiErrorCode.RATE_LIMITED, 'private text')),
    ).toEqual({ code: 'AI_UNAVAILABLE', retryable: true });
  });

  it('maps worker stages to visible progress values', () => {
    expect(
      ['FETCHING', 'READING', 'ANALYZING', 'SAVING', 'DONE'].map((stage) =>
        progressForStage(stage as 'FETCHING'),
      ),
    ).toEqual([10, 30, 60, 90, 100]);
    expect(monotonicProgress(60, 30)).toBe(60);
    expect(monotonicProgress(30, 60)).toBe(60);
  });

  it('builds a content-free structured worker failure log', () => {
    const entry = workerFailureLog({
      taskId: 'task-id',
      repoRowId: 'repo-row-id',
      stage: 'files',
      errorCode: 'UPSTREAM_UNAVAILABLE',
      httpStatus: 403,
      attempt: 2,
    });
    expect(entry).toEqual({
      taskId: 'task-id',
      repoRowId: 'repo-row-id',
      stage: 'files',
      errorCode: 'UPSTREAM_UNAVAILABLE',
      httpStatus: 403,
      attempt: 2,
    });
    const serialized = JSON.stringify(entry);
    for (const secret of ['github-token-marker', 'README text marker', 'source file marker'])
      expect(serialized).not.toContain(secret);
  });

  it('logs only structured AI validation diagnostics and emits bounded retry instructions', () => {
    const entry = analysisValidationLog({
      taskId: 'task-id',
      repoRowId: 'repo-row-id',
      stage: 'ai',
      reason: 'invalid_json',
      finishReason: 'length',
      outputTokens: 6000,
      attempt: 1,
    });
    expect(entry).toEqual({
      taskId: 'task-id',
      repoRowId: 'repo-row-id',
      stage: 'ai',
      reason: 'invalid_json',
      finishReason: 'length',
      outputTokens: 6000,
      attempt: 1,
    });
    expect(JSON.stringify(entry)).not.toMatch(/reply text|README|prompt|model output/);
    expect(analysisRetryInstruction('invalid_json')).toBe(
      'Your previous reply was not a valid JSON object. Reply with exactly one JSON object and nothing else.',
    );
    expect(analysisRetryInstruction('schema_mismatch')).toBe(
      'Your previous reply was not a valid JSON object. Reply with exactly one JSON object and nothing else.',
    );
    expect(analysisRetryInstruction('invalid_json', 'MAX_TOKENS')).toBe(
      'Your previous reply was cut off. Reply again with the complete JSON object only. Keep every field short.',
    );
    expect(analysisRetryInstruction('summary_empty_after_validation')).toBeNull();
  });

  it('fails only running tasks whose BullMQ job no longer exists', async () => {
    const prisma = {
      taskRun: {
        findMany: jest.fn().mockResolvedValue([{ id: 'lost' }, { id: 'still-running' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const queue = {
      getJob: jest.fn((id: string) => Promise.resolve(id === 'still-running' ? {} : null)),
    };
    const now = new Date('2026-12-14T00:00:00.000Z');
    await expect(sweepStaleRunningTasks(prisma as never, queue, now)).resolves.toBe(1);
    expect(prisma.taskRun.updateMany).toHaveBeenCalledWith({
      where: { id: 'lost', status: 'RUNNING' },
      data: {
        status: 'FAILED',
        errorCode: 'INTERNAL_ERROR',
        finishedAt: now,
        updatedAt: now,
      },
    });
  });
});
