import { ApiErrorException } from '../../../common/api-error.exception';
import { ApiErrorCode } from '../../../common/error-codes';

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RenderConcurrencyLimiter {
  private active = 0;
  private readonly waiters: Waiter[] = [];

  constructor(
    private readonly maxConcurrent = 4,
    private readonly queueTimeoutMs = 5000,
    private readonly setTimer = (callback: () => void, ms: number) => setTimeout(callback, ms),
    private readonly clearTimer = (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  ) {}

  async run<T>(render: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await render();
    } finally {
      release();
    }
  }

  private acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(this.releaseHandle());
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: this.setTimer(() => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(
            new ApiErrorException(503, ApiErrorCode.SERVICE_UNAVAILABLE, 'PDF renderer is busy'),
          );
        }, this.queueTimeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private releaseHandle(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next === undefined) {
        this.active -= 1;
        return;
      }
      this.clearTimer(next.timer);
      next.resolve(this.releaseHandle());
    };
  }
}
