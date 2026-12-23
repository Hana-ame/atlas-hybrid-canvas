/**
 * @file server/gate/rateLimiter.ts
 * @description 有界滑动窗口 IP 限流器（v156 Phase 4 从 server/gate/index.ts 拆离）。
 */

export interface RateLimitResult {
  ok: boolean;
  retryAfterSec?: number;
}

export interface IpRateLimiterOptions {
  maxEntries?: number;
  windowMs?: number;
  sweepIntervalMs?: number;
}

export function createIpRateLimiter(
  limitPerMin: number,
  opts: IpRateLimiterOptions = {}
): (ip: string) => RateLimitResult {
  const maxEntries = Math.max(100, opts.maxEntries ?? 10_000);
  const windowMs = Math.max(1_000, opts.windowMs ?? 60_000);
  const sweepIntervalMs = Math.max(10_000, opts.sweepIntervalMs ?? 300_000);
  const hits = new Map<string, number[]>();
  let lastSweepAt = 0;

  return (ip: string): RateLimitResult => {
    const now = Date.now();
    if (now - lastSweepAt > sweepIntervalMs || hits.size >= maxEntries) {
      lastSweepAt = now;
      for (const [key, timestamps] of hits) {
        const fresh = timestamps.filter((ts) => now - ts < windowMs);
        if (fresh.length === 0) hits.delete(key);
        else hits.set(key, fresh);
      }
      while (hits.size >= maxEntries) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey === undefined) break;
        hits.delete(oldestKey);
      }
    }
    const list = (hits.get(ip) ?? []).filter((ts) => now - ts < windowMs);
    if (list.length >= limitPerMin) {
      const oldest = list[0];
      hits.set(ip, list);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
    }
    list.push(now);
    hits.set(ip, list);
    return { ok: true };
  };
}
