import Redis from 'ioredis';
import { config } from '../config.js';
import { log } from './log.js';

// Redis is an accelerator, never a hard dependency: if it is missing or down,
// callers fall back to in-process behaviour and /ready reports it as degraded.
let client = null;
export const redisState = { healthy: false };

export function getRedis() {
  if (!config.redisUrl) return null;
  if (!client) {
    client = new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    client.on('ready', () => { redisState.healthy = true; log.info('redis_ready'); });
    client.on('error', () => { redisState.healthy = false; });
    client.on('end', () => { redisState.healthy = false; });
  }
  return client;
}

export async function closeRedis() {
  if (client) await client.quit().catch(() => {});
  client = null;
}
