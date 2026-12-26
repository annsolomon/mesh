import { getRedis, redisState } from './redis.js';
import { tooMany } from './errors.js';

const memory = new Map();

/** Fixed-window limiter. Redis-backed when available, in-memory otherwise. */
export function rateLimit({ name, limit, windowSec, key = (req) => req.user?.id || req.agent?.appId || req.ip }) {
  return async (req, _res, next) => {
    if (process.env.RATE_LIMIT_OFF === '1') return next();
    const bucket = Math.floor(Date.now() / 1000 / windowSec);
    const k = `rl:${name}:${key(req)}:${bucket}`;
    let count;
    const r = getRedis();
    if (r && redisState.healthy) {
      try {
        count = await r.incr(k);
        if (count === 1) await r.expire(k, windowSec + 1);
      } catch { count = undefined; }
    }
    if (count === undefined) {
      count = (memory.get(k) || 0) + 1;
      memory.set(k, count);
      if (memory.size > 50_000) memory.clear();
    }
    if (count > limit) return next(tooMany());
    next();
  };
}
