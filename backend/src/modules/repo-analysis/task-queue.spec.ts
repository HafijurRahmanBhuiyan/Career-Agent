import { Queue } from 'bullmq';
import { queueHealth, REPO_ANALYSIS_JOB_OPTIONS, repoAnalysisJobData } from './task-queue';

describe('repo analysis queue helpers', () => {
  it('configures bounded retention and exponential retries', () => {
    expect(REPO_ANALYSIS_JOB_OPTIONS).toEqual({
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: { age: 3_600, count: 200 },
      removeOnFail: { age: 86_400 },
    });
  });

  it('stores only the task run id in the job payload', () => {
    expect(repoAnalysisJobData('task-id')).toEqual({ taskRunId: 'task-id' });
    expect(Object.keys(repoAnalysisJobData('task-id'))).toEqual(['taskRunId']);
  });

  it('reports queue health without leaking queue errors', async () => {
    const healthy = { getJobCounts: jest.fn().mockResolvedValue({ waiting: 0 }) };
    const unavailable = { getJobCounts: jest.fn().mockRejectedValue(new Error('redis secret')) };
    await expect(queueHealth(healthy as unknown as Queue)).resolves.toBe(true);
    await expect(queueHealth(unavailable as unknown as Queue)).resolves.toBe(false);
    expect(healthy.getJobCounts).toHaveBeenCalledWith('waiting', 'active', 'delayed');
  });
});
