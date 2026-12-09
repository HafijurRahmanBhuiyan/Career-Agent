import { Injectable } from '@nestjs/common';
import { ApiErrorCode } from '../../common/error-codes';
import { ApiErrorException } from '../../common/api-error.exception';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { AppConfigService } from '../../config/app-config.service';
import { RATE_LIMITED_MESSAGE } from './auth.constants';

@Injectable()
export class AuthRateLimiter {
  private readonly limiter = new FixedWindowLimiter();

  constructor(private readonly config: AppConfigService) {}

  consume(key: string): void {
    this.limiter.consume(
      key,
      this.config.authRateLimitMax,
      this.config.authRateLimitWindowMs,
      () => {
        throw new ApiErrorException(429, ApiErrorCode.RATE_LIMITED, RATE_LIMITED_MESSAGE);
      },
    );
  }

  get hits() {
    return this.limiter.trackedHits;
  }
}
