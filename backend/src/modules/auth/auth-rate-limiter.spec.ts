import { ApiErrorException } from '../../common/api-error.exception';
import { AppConfigService } from '../../config/app-config.service';
import { AuthRateLimiter } from './auth-rate-limiter';

describe('AuthRateLimiter', () => {
  const config = { authRateLimitMax: 2, authRateLimitWindowMs: 1_000 } as AppConfigService;
  let limiter: AuthRateLimiter;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    limiter = new AuthRateLimiter(config);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('removes expired keys while limiting still works for active keys', () => {
    limiter.consume('first-ip:auth:google');
    jest.advanceTimersByTime(1_001);
    limiter.consume('second-ip:auth:google');

    const hits = (limiter as unknown as { hits: Map<string, unknown> }).hits;
    expect(hits.has('first-ip:auth:google')).toBe(false);
    expect(hits.has('second-ip:auth:google')).toBe(true);
    expect(hits.size).toBe(1);

    limiter.consume('second-ip:auth:google');
    expect(() => limiter.consume('second-ip:auth:google')).toThrow(ApiErrorException);
  });

  it('keeps the map bounded when many unique keys are seen in one window', () => {
    for (let index = 0; index < 10_001; index += 1) {
      limiter.consume(`ip-${index}:auth:nonce`);
    }

    const hits = (limiter as unknown as { hits: Map<string, unknown> }).hits;
    expect(hits.size).toBeLessThanOrEqual(10_000);
    expect(() => limiter.consume('ip-0:auth:nonce')).not.toThrow();
  });
});
