export interface RateLimitHit {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

export class FixedWindowLimiter {
  private readonly hits = new Map<string, RateLimitHit>();
  private lastSweepAt = 0;

  consume(key: string, max: number, windowMs: number, onLimit: () => never): void {
    const now = Date.now();
    this.sweep(now, windowMs);

    let hit = this.hits.get(key);
    if (hit === undefined || hit.resetAt <= now) {
      hit = { count: 0, resetAt: now + windowMs };
      this.hits.set(key, hit);
    }
    if (hit.count >= max) onLimit();
    hit.count += 1;
  }

  get trackedHits(): Map<string, RateLimitHit> {
    return this.hits;
  }

  private sweep(now: number, windowMs: number): void {
    if (now - this.lastSweepAt < windowMs && this.hits.size < MAX_TRACKED_KEYS) return;
    this.lastSweepAt = now;
    for (const [key, hit] of this.hits) {
      if (hit.resetAt <= now) this.hits.delete(key);
    }
    if (this.hits.size >= MAX_TRACKED_KEYS) {
      const byExpiry = [...this.hits.entries()].sort(
        (left, right) => left[1].resetAt - right[1].resetAt,
      );
      for (const [key] of byExpiry) {
        if (this.hits.size < MAX_TRACKED_KEYS) break;
        this.hits.delete(key);
      }
    }
  }
}
