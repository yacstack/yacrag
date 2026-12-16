import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/rate-limit.ts';

describe('RateLimiter', () => {
  it('lets the limit through per minute, then names the seconds to wait', () => {
    const l = new RateLimiter({ search: 3, chat: 1 });
    const t0 = 1_000_000;
    expect([0, 1, 2].map((i) => l.take('search', 'user:a', t0 + i * 1000))).toEqual([null, null, null]);
    expect(l.take('search', 'user:a', t0 + 10_000)).toBe(50);
    // A refused request does not count: once the first one leaves the window, one more fits.
    expect(l.take('search', 'user:a', t0 + 60_000)).toBeNull();
    expect(l.take('search', 'user:a', t0 + 60_500)).toBe(1);
  });

  it('counts each caller and each kind apart', () => {
    const l = new RateLimiter({ search: 1, chat: 1 });
    expect(l.take('search', 'user:a', 0)).toBeNull();
    expect(l.take('search', 'user:b', 0)).toBeNull();
    expect(l.take('chat', 'user:a', 0)).toBeNull();
    expect(l.take('search', 'user:a', 1)).not.toBeNull();
    expect(l.take('search', 'service_key:a', 1)).toBeNull();
  });

  it('0 means no limit', () => {
    const l = new RateLimiter({ search: 0, chat: 0 });
    for (let i = 0; i < 1000; i++) expect(l.take('chat', 'user:a', i)).toBeNull();
  });
});
