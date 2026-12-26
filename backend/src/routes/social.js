import { Router } from 'express';
import { z } from 'zod';
import { many, one, q, tx } from '../db/pool.js';
import { decodeCursor, encodeCursor, send, wrap } from '../lib/http.js';
import { forbidden, notFound } from '../lib/errors.js';
import { requireUser } from '../auth/middleware.js';
import { rateLimit } from '../lib/ratelimit.js';
import { createPost, postInput, POST_SELECT, POST_VISIBLE, shapePost } from '../services/posts.js';
import { analyze } from '../intelligence/lens.js';
import { publicUser } from './auth.js';
import { notify } from '../services/notify.js';
import { audit } from '../lib/audit.js';

export const socialRouter = Router();
const PAGE = 20;

// ── users ────────────────────────────────────────────────────────────
socialRouter.get('/users/me', requireUser, wrap(async (req, res) => {
  const u = await one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!u) throw notFound();
  const entity = u.entity_id ? await one('SELECT id, name, industry, status FROM entities WHERE id = $1', [u.entity_id]) : null;
  const application = await one(`SELECT id, name, industry, status, review_note, created_at FROM entities WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 1`, [u.id]);
  send(res, { ...publicUser(u), email: u.email, entity, application });
}));

socialRouter.patch('/users/me', requireUser, wrap(async (req, res) => {
  const b = z.object({ displayName: z.string().trim().min(1).max(50).optional(), bio: z.string().trim().max(160).optional() }).parse(req.body);
  const u = await one(`UPDATE users SET display_name = COALESCE($2, display_name), bio = COALESCE($3, bio) WHERE id = $1 RETURNING *`,
    [req.user.id, b.displayName ?? null, b.bio ?? null]);
  send(res, publicUser(u));
}));

socialRouter.get('/users/:handle', wrap(async (req, res) => {
  const u = await one(`SELECT u.*,
      (SELECT count(*) FROM follows WHERE followee_id = u.id)::int AS followers,
      (SELECT count(*) FROM follows WHERE follower_id = u.id)::int AS following,
      (SELECT count(*) FROM posts WHERE author_id = u.id AND deleted_at IS NULL AND reply_to IS NULL)::int AS posts,
      (SELECT count(*) FROM signals WHERE reporter_id = u.id)::int AS signals,
      EXISTS (SELECT 1 FROM follows WHERE follower_id = $2 AND followee_id = u.id) AS followed_by_me
    FROM users u WHERE u.handle = $1 AND u.suspended_at IS NULL`, [req.params.handle.toLowerCase(), req.user?.id ?? null]);
  if (!u) throw notFound('No one with that handle');
  const entity = u.entity_id ? await one(`SELECT id, name, industry FROM entities WHERE id = $1 AND status = 'VERIFIED'`, [u.entity_id]) : null;
  send(res, { ...publicUser(u), entity, stats: { followers: u.followers, following: u.following, posts: u.posts, signals: u.signals }, followedByMe: u.followed_by_me });
}));

socialRouter.get('/users/:handle/posts', wrap(async (req, res) => {
  const viewer = req.user?.id ?? null;
  const rows = await many(`${POST_SELECT} WHERE ${POST_VISIBLE} AND u.handle = $2 AND p.reply_to IS NULL
    ORDER BY p.created_at DESC LIMIT 50`, [viewer, req.params.handle.toLowerCase()]);
  send(res, { items: rows.map(shapePost) });
}));

for (const [path, table, a, b, kind] of [['follow', 'follows', 'follower_id', 'followee_id', 'FOLLOW'], ['block', 'blocks', 'blocker_id', 'blocked_id', null]]) {
  socialRouter.post(`/users/:id/${path}`, requireUser, rateLimit({ name: path, limit: 120, windowSec: 3600 }), wrap(async (req, res) => {
    if (req.params.id === req.user.id) throw forbidden("You can't do that to yourself");
    const target = await one('SELECT id FROM users WHERE id = $1', [req.params.id]);
    if (!target) throw notFound();
    if (path === 'follow' && await one('SELECT 1 FROM blocks WHERE blocker_id = $1 AND blocked_id = $2', [req.params.id, req.user.id])) throw forbidden("You can't follow this account");
    const r = await q(`INSERT INTO ${table} (${a}, ${b}) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [req.user.id, req.params.id]);
    if (path === 'block') await q('DELETE FROM follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)', [req.user.id, req.params.id]);
    if (kind && r.rowCount) await notify({ q }, req.params.id, { kind, title: `@${req.user.handle} followed you`, ref: `user:${req.user.handle}` });
    send(res, { ok: true });
  }));
  socialRouter.delete(`/users/:id/${path}`, requireUser, wrap(async (req, res) => {
    await q(`DELETE FROM ${table} WHERE ${a} = $1 AND ${b} = $2`, [req.user.id, req.params.id]);
    send(res, { ok: true });
  }));
}

// ── posts ────────────────────────────────────────────────────────────
socialRouter.post('/lens/analyze', rateLimit({ name: 'lens', limit: 120, windowSec: 60, key: (r) => r.user?.id || r.ip }), wrap(async (req, res) => {
  const { text } = z.object({ text: z.string().min(1).max(1000) }).parse(req.body);
  send(res, analyze(text));
}));

socialRouter.post('/posts', requireUser, rateLimit({ name: 'post', limit: 30, windowSec: 300 }), wrap(async (req, res) => {
  const input = postInput.parse(req.body);
  const deviceId = req.get('x-device-id') || null;
  const out = await tx(async (db) => {
    const r = await createPost(db, { ...input, senderId: undefined }, { userId: req.user.id, deviceId });
    if (r.created && input.replyTo) {
      const parent = await db.one('SELECT author_id FROM posts WHERE id = $1', [input.replyTo]);
      if (parent?.author_id && parent.author_id !== req.user.id) {
        await notify(db, parent.author_id, { kind: 'REPLY', title: `@${req.user.handle} replied`, body: input.content.slice(0, 120), ref: `post:${input.replyTo}` });
      }
    }
    return r;
  });
  const row = await one(`${POST_SELECT} WHERE p.id = $2`, [req.user.id, out.post.id]);
  send(res, { post: shapePost(row), created: out.created, lens: out.lens ?? null }, out.created ? 201 : 200);
}));

socialRouter.get('/posts/:id', wrap(async (req, res) => {
  const viewer = req.user?.id ?? null;
  const row = await one(`${POST_SELECT} WHERE ${POST_VISIBLE} AND p.id = $2`, [viewer, req.params.id]);
  if (!row) throw notFound('This post is unavailable');
  const replies = await many(`${POST_SELECT} WHERE ${POST_VISIBLE} AND p.reply_to = $2 ORDER BY p.created_at ASC LIMIT 200`, [viewer, req.params.id]);
  const parent = row.reply_to ? await one(`${POST_SELECT} WHERE ${POST_VISIBLE} AND p.id = $2`, [viewer, row.reply_to]) : null;
  send(res, { post: shapePost(row), parent: parent ? shapePost(parent) : null, replies: replies.map(shapePost) });
}));

socialRouter.delete('/posts/:id', requireUser, wrap(async (req, res) => {
  const p = await one('SELECT author_id FROM posts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
  if (!p) throw notFound();
  const me = await one('SELECT role FROM users WHERE id = $1', [req.user.id]);
  if (p.author_id !== req.user.id && me?.role !== 'ADMIN') throw forbidden();
  await q('UPDATE posts SET deleted_at = now() WHERE id = $1', [req.params.id]);
  if (p.author_id !== req.user.id) await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'POST_REMOVED', target: req.params.id, requestId: req.id });
  send(res, { ok: true });
}));

for (const [path, table, kind] of [['like', 'likes', 'LIKE'], ['bookmark', 'bookmarks', null]]) {
  socialRouter.post(`/posts/:id/${path}`, requireUser, rateLimit({ name: path, limit: 300, windowSec: 300 }), wrap(async (req, res) => {
    const p = await one(`SELECT id, author_id FROM posts p WHERE ${POST_VISIBLE} AND p.id = $2`, [req.user.id, req.params.id]);
    if (!p) throw notFound('This post is unavailable');
    const r = await q(`INSERT INTO ${table} (user_id, post_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [req.user.id, req.params.id]);
    if (kind && r.rowCount && p.author_id && p.author_id !== req.user.id) {
      await notify({ q }, p.author_id, { kind, title: `@${req.user.handle} liked your post`, ref: `post:${p.id}` });
    }
    send(res, { ok: true });
  }));
  socialRouter.delete(`/posts/:id/${path}`, requireUser, wrap(async (req, res) => {
    await q(`DELETE FROM ${table} WHERE user_id = $1 AND post_id = $2`, [req.user.id, req.params.id]);
    send(res, { ok: true });
  }));
}

// ── feed ─────────────────────────────────────────────────────────────
// "For you" is NOT engagement ranked: issue posts get a time boost by severity,
// so a 2-like post about a broken bridge can sit above a viral sunset.
const RANK = `(p.created_at + CASE WHEN p.signal_suggested THEN
   CASE p.severity WHEN 'CRITICAL' THEN interval '6 hours' WHEN 'HIGH' THEN interval '3 hours' ELSE interval '1 hour' END
   ELSE interval '0' END)`;

socialRouter.get('/feed', wrap(async (req, res) => {
  const { tab = 'for_you', cursor } = z.object({ tab: z.enum(['for_you', 'following', 'mesh', 'issues']).optional(), cursor: z.string().optional() }).parse(req.query);
  const viewer = req.user?.id ?? null;
  if (tab === 'following' && !viewer) return send(res, { items: [], nextCursor: null });
  const c = decodeCursor(cursor);
  const params = [viewer];
  let where = `${POST_VISIBLE} AND p.reply_to IS NULL`;
  if (tab === 'following') where += ` AND (p.author_id = $1 OR p.author_id IN (SELECT followee_id FROM follows WHERE follower_id = $1))`;
  if (tab === 'mesh') where += ' AND p.via_mesh';
  if (tab === 'issues') where += ' AND p.signal_suggested';
  if (c?.r && c?.id) { params.push(c.r, c.id); where += ` AND (${RANK}, p.id) < ($2::timestamptz, $3::uuid)`; }
  const rows = await many(`SELECT *, rank_ts::text AS rank_txt FROM (${POST_SELECT.replace('SELECT p.id,', `SELECT ${RANK} AS rank_ts, p.id,`)} WHERE ${where}) x
    ORDER BY rank_ts DESC, id DESC LIMIT ${PAGE + 1}`, params);
  const page = rows.slice(0, PAGE);
  const last = page.at(-1);
  send(res, { items: page.map(shapePost), nextCursor: rows.length > PAGE && last ? encodeCursor({ r: last.rank_txt, id: last.id }) : null });
}));

socialRouter.get('/bookmarks', requireUser, wrap(async (req, res) => {
  const rows = await many(`${POST_SELECT} JOIN bookmarks bm ON bm.post_id = p.id AND bm.user_id = $1
    WHERE ${POST_VISIBLE} ORDER BY bm.created_at DESC LIMIT 100`, [req.user.id]);
  send(res, { items: rows.map(shapePost) });
}));

socialRouter.get('/search', rateLimit({ name: 'search', limit: 60, windowSec: 60, key: (r) => r.user?.id || r.ip }), wrap(async (req, res) => {
  const { q: term } = z.object({ q: z.string().trim().min(1).max(80) }).parse(req.query);
  const like = `%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const viewer = req.user?.id ?? null;
  const [people, posts, cases, entities] = await Promise.all([
    many(`SELECT * FROM users WHERE suspended_at IS NULL AND (handle ILIKE $1 OR display_name ILIKE $1) ORDER BY (role <> 'USER') DESC, created_at LIMIT 8`, [like]),
    many(`${POST_SELECT} WHERE ${POST_VISIBLE} AND p.content ILIKE $2 ORDER BY p.created_at DESC LIMIT 20`, [viewer, like]),
    many(`SELECT id, case_no, title, category, status, independent_reports FROM cases WHERE title ILIKE $1 OR place ILIKE $1 ORDER BY updated_at DESC LIMIT 8`, [like]),
    many(`SELECT id, name, industry, service_area FROM entities WHERE status = 'VERIFIED' AND (name ILIKE $1 OR service_area ILIKE $1 OR industry ILIKE $1) LIMIT 8`, [like]),
  ]);
  send(res, { people: people.map(publicUser), posts: posts.map(shapePost), cases, entities });
}));

// ── notifications ────────────────────────────────────────────────────
socialRouter.get('/notifications', requireUser, wrap(async (req, res) => {
  const rows = await many('SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 100', [req.user.id]);
  const unread = rows.filter((r) => !r.read_at).length;
  send(res, { unread, items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, ref: r.ref, read: Boolean(r.read_at), createdAt: r.created_at })) });
}));
socialRouter.post('/notifications/read-all', requireUser, wrap(async (req, res) => {
  await q('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
  send(res, { ok: true });
}));
