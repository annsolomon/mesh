// Outbound-request guard for URLs that agents choose (webhooks, Supreme query_url).
// Prevents SSRF into the server's own network in production.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config } from '../config.js';

export function isPrivateAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith('::ffff:')) return isPrivateAddress(x.slice(7));
    return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80');
  }
  return true; // not an IP at all: treat as unsafe
}

/** Throws unless the URL is http(s) and (in production) resolves only to public addresses. */
export async function assertSafeTarget(rawUrl, { allowPrivate = config.allowPrivateTargets } = {}) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('blocked: only http(s) targets');
  if (config.isProd && url.protocol !== 'https:' && !allowPrivate) throw new Error('blocked: https required');
  if (allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error('blocked: target resolves to a private address');
  return url;
}
