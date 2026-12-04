import { Injectable, Logger } from '@nestjs/common';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { RedisService } from '../../redis/redis.service';
import { NONCE_KEY_PREFIX, SERVICE_UNAVAILABLE_MESSAGE } from './auth.constants';
import { generateOpaqueToken } from './tokens';

@Injectable()
export class NonceService {
  private readonly logger = new Logger(NonceService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  async issue(requestId?: string): Promise<string> {
    const nonce = generateOpaqueToken(16);

    try {
      await this.redis.setWithTtl(`${NONCE_KEY_PREFIX}${nonce}`, '1', this.config.nonceTtlSeconds);
    } catch (error) {
      this.logRedisFailure('issue', requestId, error);
      throw this.serviceUnavailable();
    }

    return nonce;
  }

  async consume(nonce: string, requestId?: string): Promise<boolean> {
    if (nonce.length === 0) {
      return false;
    }

    try {
      return (await this.redis.getAndDelete(`${NONCE_KEY_PREFIX}${nonce}`)) !== null;
    } catch (error) {
      this.logRedisFailure('consume', requestId, error);
      throw this.serviceUnavailable();
    }
  }

  private logRedisFailure(
    operation: 'issue' | 'consume',
    requestId: string | undefined,
    error: unknown,
  ): void {
    const message = error instanceof Error ? error.name : 'RedisError';
    this.logger.error({
      msg: 'Auth nonce store unavailable',
      operation,
      requestId: requestId ?? 'unknown',
      errorName: message,
    });
  }

  private serviceUnavailable(): ApiErrorException {
    return new ApiErrorException(
      503,
      ApiErrorCode.SERVICE_UNAVAILABLE,
      SERVICE_UNAVAILABLE_MESSAGE,
    );
  }
}
