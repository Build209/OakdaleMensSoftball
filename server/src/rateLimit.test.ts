import { describe, expect, it } from 'vitest';
import { FailureLimiter } from './rateLimit.js';

describe('FailureLimiter', () => {
  it('blocks after the limit and frees up as the window passes', () => {
    let now = 1_000_000;
    const limiter = new FailureLimiter({ maxFailures: 2, windowMs: 60_000, now: () => now });
    expect(limiter.retryAfterSeconds('k')).toBe(0);
    limiter.recordFailure('k');
    expect(limiter.retryAfterSeconds('k')).toBe(0);
    limiter.recordFailure('k');
    expect(limiter.retryAfterSeconds('k')).toBe(60);
    now += 30_000;
    expect(limiter.retryAfterSeconds('k')).toBe(30);
    now += 30_001;
    expect(limiter.retryAfterSeconds('k')).toBe(0);
  });

  it('tracks keys separately and can be reset', () => {
    const limiter = new FailureLimiter({ maxFailures: 1, windowMs: 1000, now: () => 5 });
    limiter.recordFailure('a');
    expect(limiter.retryAfterSeconds('a')).toBeGreaterThan(0);
    expect(limiter.retryAfterSeconds('b')).toBe(0);
    limiter.reset('a');
    expect(limiter.retryAfterSeconds('a')).toBe(0);
  });
});
