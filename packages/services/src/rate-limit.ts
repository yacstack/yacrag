import type { Principal } from '@yacrag/auth';
import { log } from '@yacrag/core';
import { ServiceError } from './errors.ts';
import type { Runtime } from './runtime.ts';

/** What a request costs: a search (embedding, index) or an answer of the language model (chat, research). */
export type RateKind = 'search' | 'chat';

const WINDOW_MS = 60_000;

/**
 * Sliding one-minute window per caller and kind, in memory of this process (api and mcp count apart). Keeps only
 * the times inside the window, so memory stays bounded by the active callers.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = 0;

  constructor(private readonly limits: Record<RateKind, number>) {}

  /** Counts one request; returns the seconds to wait when the caller is over the limit (nothing is counted then). */
  take(kind: RateKind, caller: string, now = Date.now()): number | null {
    const limit = this.limits[kind];
    if (!limit) return null;
    this.sweep(now);
    const key = `${kind}:${caller}`;
    const times = (this.hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    if (times.length >= limit) {
      this.hits.set(key, times);
      return Math.max(1, Math.ceil((times[0]! + WINDOW_MS - now) / 1000));
    }
    times.push(now);
    this.hits.set(key, times);
    return null;
  }

  /** Drops callers without a request in the last minute (at most once a minute). */
  private sweep(now: number) {
    if (now - this.lastSweep < WINDOW_MS) return;
    this.lastSweep = now;
    for (const [key, times] of this.hits) if (!times.some((t) => now - t < WINDOW_MS)) this.hits.delete(key);
  }
}

const limiters = new WeakMap<Runtime, RateLimiter>();

/**
 * Throws 429 `rate_limited` when the caller (person or key, by principal id) made too many requests of this kind
 * in the last minute. Limits: `RATE_LIMIT_SEARCH_PER_MINUTE`, `RATE_LIMIT_CHAT_PER_MINUTE`.
 */
export function enforceRateLimit(rt: Runtime, p: Principal, kind: RateKind): void {
  let l = limiters.get(rt);
  if (!l) {
    l = new RateLimiter({ search: rt.c.RATE_LIMIT_SEARCH_PER_MINUTE, chat: rt.c.RATE_LIMIT_CHAT_PER_MINUTE });
    limiters.set(rt, l);
  }
  const wait = l.take(kind, `${p.kind}:${p.id}`);
  if (wait === null) return;
  log('warn', 'rate.limited', { kind, actor: p.id, actorType: p.kind, retryAfter: wait });
  throw new ServiceError(429, 'rate_limited', `Zu viele Anfragen, bitte in ${wait} s erneut versuchen`, {
    retryAfter: wait,
  });
}
