import { Injectable } from '@nestjs/common';
import { ApiErrorCode } from '../../common/error-codes';
import { ApiErrorException } from '../../common/api-error.exception';
import { AppConfigService } from '../../config/app-config.service';
import { RATE_LIMITED_MESSAGE } from './auth.constants';

const MAX_TRACKED_KEYS = 10_000;

interface RateLimitHit {
  count: number;
  resetAt: number;
}

@Injectable()
export class AuthRateLimiter {
  private readonly hits = new Map<string, RateLimitHit>();
  private lastSweepAt = 0;

  constructor(private readonly config: AppConfigService) {}

  consume(key: string): void {
    const now = Date.now();
    const windowMs = this.config.authRateLimitWindowMs;
    const max = this.config.authRateLimitMax;

    this.sweep(now, windowMs);

    let hit = this.hits.get(key);
    if (hit === undefined || hit.resetAt <= now) {
      hit = { count: 0, resetAt: now + windowMs };
      this.hits.set(key, hit);
    }

    if (hit.count >= max) {
      throw new ApiErrorException(429, ApiErrorCode.RATE_LIMITED, RATE_LIMITED_MESSAGE);
    }

    hit.count += 1;
  }

  private sweep(now: number, windowMs: number): void {
    if (now - this.lastSweepAt < windowMs && this.hits.size < MAX_TRACKED_KEYS) {
      return;
    }

    this.lastSweepAt = now;

    for (const [key, hit] of this.hits) {
      if (hit.resetAt <= now) {
        this.hits.delete(key);
      }
    }

    if (this.hits.size >= MAX_TRACKED_KEYS) {
      const byExpiry = [...this.hits.entries()].sort(
        (left, right) => left[1].resetAt - right[1].resetAt,
      );
      for (const [key] of byExpiry) {
        if (this.hits.size < MAX_TRACKED_KEYS) {
          break;
        }
        this.hits.delete(key);
      }
    }
  }
}
