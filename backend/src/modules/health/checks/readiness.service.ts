import { Inject, Injectable } from '@nestjs/common';
import { READINESS_TIMEOUT_MS } from './dependency-check';
import type { DependencyName, DependencyState } from './dependency-check';
import { HEALTH_CHECKS } from './health-checks.token';
import type { HealthChecks } from './health-checks.token';

export interface ReadinessReport {
  status: 'ok' | 'error';
  checks: Record<DependencyName, DependencyState>;
}

function withTimeout(work: Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('readiness check timed out')),
      READINESS_TIMEOUT_MS,
    );

    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('readiness check failed'));
      },
    );
  });
}

@Injectable()
export class ReadinessService {
  constructor(@Inject(HEALTH_CHECKS) private readonly checks: HealthChecks) {}

  async check(): Promise<ReadinessReport> {
    const entries = await Promise.all(
      this.checks.map(async (check): Promise<[DependencyName, DependencyState]> => {
        const state = await withTimeout(check.check()).then(
          () => 'up' as const,
          () => 'down' as const,
        );
        return [check.name, state];
      }),
    );

    const result = Object.fromEntries(entries) as Record<DependencyName, DependencyState>;
    return {
      status: Object.values(result).every((state) => state === 'up') ? 'ok' : 'error',
      checks: result,
    };
  }
}
