// Offline → online bridge. A phone uploads everything it holds that the cloud may not have:
// its own posts AND posts it received over the mesh (acting as an Internet gateway).
import { Router } from 'express';
import { z } from 'zod';
import { many, q, tx } from '../db/pool.js';
import { send, wrap } from '../lib/http.js';
import { requireUser } from '../auth/middleware.js';
import { rateLimit } from '../lib/ratelimit.js';
import { createPost, postInput, POST_SELECT, POST_VISIBLE, shapePost } from '../services/posts.js';
import { createSignal, signalInput } from './civic.js';
import { ApiError } from '../lib/errors.js';

export const syncRouter = Router();

const actionInput = z.object({
  id: z.string().min(8).max(80),                    // idempotency key generated on the phone
  type: z.enum(['LIKE', 'UNLIKE', 'BOOKMARK', 'UNBOOKMARK']),
  postId: z.string().uuid(),
});

syncRouter.post('/push', requireUser, rateLimit({ name: 'sync', limit: 120, windowSec: 300 }), wrap(async (req, res) => {
  const b = z.object({
    deviceId: z.string().min(8).max(80),
    posts: z.array(z.unknown()).max(200).default([]),
    signals: z.array(z.unknown()).max(50).default([]),
    actions: z.array(z.unknown()).max(200).default([]),
  }).parse(req.body);
  const results = { posts: [], signals: [], actions: [] };

  // posts first (signals/actions may reference them); each item is its own transaction
  const parents = [...b.posts].sort((x, y) => Number(Boolean(x?.replyTo)) - Number(Boolean(y?.replyTo)));
  for (const raw of parents) {
    const parsed = postInput.safeParse(raw);
    if (!parsed.success) { results.posts.push({ id: raw?.id ?? null, status: 'REJECTED', reason: 'invalid' }); continue; }
    try {
      const r = await tx((db) => createPost(db, parsed.data, { userId: req.user.id, deviceId: b.deviceId }));
      results.posts.push({ id: parsed.data.id, status: r.created ? 'ACCEPTED' : 'DUPLICATE', seq: r.post.seq });
    } catch (e) {
      results.posts.push({ id: parsed.data.id, status: 'REJECTED', reason: e instanceof ApiError ? e.message : 'error' });
    }
  }
  for (const raw of b.signals) {
    const parsed = signalInput.safeParse(raw);
    if (!parsed.success) { results.signals.push({ id: raw?.id ?? null, status: 'REJECTED', reason: 'invalid' }); continue; }
    try {
      const r = await tx((db) => createSignal(db, parsed.data, { userId: req.user.id, deviceId: b.deviceId }));
      results.signals.push({ id: parsed.data.id, status: r.created ? 'ACCEPTED' : 'DUPLICATE', caseId: r.signal.case_id });
    } catch (e) {
      const retry = e instanceof ApiError && e.status === 422; // parent post not here yet → try later
      results.signals.push({ id: parsed.data.id, status: retry ? 'RETRY' : 'REJECTED', reason: e instanceof ApiError ? e.message : 'error' });
    }
  }
  for (const raw of b.actions) {
    const parsed = actionInput.safeParse(raw);
    if (!parsed.success) { results.actions.push({ id: raw?.id ?? null, status: 'REJECTED' }); continue; }
    const a = parsed.data;
    const table = a.type.includes('LIKE') ? 'likes' : 'bookmarks';
    const r = a.type.startsWith('UN')
      ? await q(`DELETE FROM ${table} WHERE user_id = $1 AND post_id = $2`, [req.user.id, a.postId])
      : await q(`INSERT INTO ${table} (user_id, post_id) SELECT $1, id FROM posts WHERE id = $2 ON CONFLICT DO NOTHING`, [req.user.id, a.postId]);
    results.actions.push({ id: a.id, status: 'ACCEPTED', changed: r.rowCount > 0 });
  }
  await q('UPDATE devices SET last_seen = now() WHERE id = $1 AND user_id = $2', [b.deviceId, req.user.id]);
  send(res, results);
}));

/** Cursor = last seen posts.seq. Returns only what this viewer may see. */
syncRouter.get('/pull', requireUser, wrap(async (req, res) => {
  const { since } = z.object({ since: z.coerce.number().int().min(0).default(0) }).parse(req.query);
  const rows = await many(`${POST_SELECT} WHERE ${POST_VISIBLE} AND p.seq > $2 ORDER BY p.seq ASC LIMIT 200`, [req.user.id, since]);
  send(res, { items: rows.map(shapePost), nextCursor: rows.length ? rows.at(-1).seq : since, hasMore: rows.length === 200 });
}));
