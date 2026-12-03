import type { DependencyCheck } from './dependency-check';

export const HEALTH_CHECKS = Symbol('HEALTH_CHECKS');

export type HealthChecks = readonly DependencyCheck[];
