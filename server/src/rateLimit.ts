/**
 * Tiny in-memory failure limiter for login attempts. No dependencies; state
 * resets on restart, which is fine for slowing down password guessing.
 */
export interface FailureLimiterOptions {
  maxFailures: number;
  windowMs: number;
  now?: () => number;
}

export class FailureLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(opts: FailureLimiterOptions) {
    this.maxFailures = opts.maxFailures;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? Date.now;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept;
  }

  /** Seconds until another attempt is allowed, or 0 when not blocked. */
  retryAfterSeconds(key: string): number {
    const kept = this.recent(key);
    if (kept.length < this.maxFailures) return 0;
    return Math.max(1, Math.ceil((kept[0] + this.windowMs - this.now()) / 1000));
  }

  recordFailure(key: string): void {
    const kept = this.recent(key);
    kept.push(this.now());
    this.hits.set(key, kept);
    if (this.hits.size > 10000) this.hits.clear();
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}
