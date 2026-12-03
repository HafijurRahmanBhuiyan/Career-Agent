export const READINESS_TIMEOUT_MS = 2_000;

export type DependencyName = 'database' | 'redis';
export type DependencyState = 'up' | 'down';

export interface DependencyCheck {
  readonly name: DependencyName;
  check(): Promise<void>;
}
