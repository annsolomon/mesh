import { z } from 'zod';
import { analyze } from '../intelligence/lens.js';
import { canonicalPostPayload, verifyDeviceSignature } from '../lib/crypto.js';
import { publish } from '../realtime/bus.js';
import { badRequest } from '../lib/errors.js';

export const postInput = z.object({
  id: z.string().uuid(),
  content: z.string().trim().min(1).max(1000),
  visibility: z.enum(['PUBLIC', 'FOLLOWERS']).default('PUBLIC'),
  replyTo: z.string().uuid().nullish(),
  repostOf: z.string().uuid().nullish(),
  mediaUrl: z.string().max(500).nullish(),
  place: z.string().trim().max(80).nullish(),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  createdAt: z.number().int().positive().optional(),   // author's clock, ms
  // mesh provenance (present when a phone uploads something it received over the mesh)
  senderId: z.string().max(80).optional(),
  authorLabel: z.string().max(60).optional(),
  hopCount: z.number().int().min(0).max(16).optional(),
  signature: z.string().max(400).nullish(),
  publicKey: z.string().max(400).nullish(),
});

const clampTime = (ms) => {
  const now = Date.now();
  if (!ms) return new Date(now);
  // never trust a client clock blindly: no future posts, nothing older than 30 days
  return new Date(Math.min(now, Math.max(ms, now - 30 * 86400_000)));
};

/**
 * Idempotent create. `uploader` = { userId, deviceId }. If `input.senderId` differs from
 * the uploader's device, this is a mesh relay: the uploader acted as an Internet gateway.
 */
export async function createPost(db, input, uploader, { isDemo = false } = {}) {
  const existing = await db.one('SELECT id, seq FROM posts WHERE id = $1', [input.id]);
  if (existing) return { post: existing, created: false };

  const senderDevice = input.senderId || uploader.deviceId || null;
  const relayed = Boolean(input.senderId && uploader.deviceId && input.senderId !== uploader.deviceId);

  let authorId = null;
  if (!relayed) authorId = uploader.userId ?? null;
  const device = senderDevice ? await db.one('SELECT id, user_id, public_key FROM devices WHERE id = $1', [senderDevice]) : null;
  if (relayed) authorId = device?.user_id ?? null;

  // signature: trust only the key the device registered itself; an embedded key is "unknown"
  let signatureState = 'UNSIGNED';
  if (input.signature && senderDevice) {
    const payload = canonicalPostPayload({ id: input.id, senderId: senderDevice, timestamp: input.createdAt, content: input.content });
    if (device?.public_key) {
      signatureState = verifyDeviceSignature(device.public_key, payload, input.signature) ? 'VALID' : 'INVALID';
    } else if (input.publicKey) {
      signatureState = verifyDeviceSignature(input.publicKey, payload, input.signature) ? 'UNKNOWN_KEY' : 'INVALID';
    }
  }
  if (relayed && signatureState === 'INVALID') throw badRequest('Relayed post failed signature verification');

  if (input.replyTo) {
    const parent = await db.one('SELECT id FROM posts WHERE id = $1 AND deleted_at IS NULL', [input.replyTo]);
    if (!parent) throw badRequest('The post you are replying to is not available');
  }

  const lens = analyze(input.content);
  const row = await db.one(`
    INSERT INTO posts (id, author_id, author_device_id, author_label, content, visibility, reply_to, repost_of,
      media_url, place, lat, lng, via_mesh, hop_count, relayed_by, signature, signature_state,
      topic, intent, severity, sentiment, signal_suggested, is_demo, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
    ON CONFLICT (id) DO NOTHING
    RETURNING id, seq`,
    [input.id, authorId, senderDevice, input.authorLabel ?? '', input.content, input.visibility,
      input.replyTo ?? null, input.repostOf ?? null, input.mediaUrl ?? null, input.place ?? null,
      input.lat ?? null, input.lng ?? null, relayed || (input.hopCount ?? 0) > 0, input.hopCount ?? 0,
      relayed ? uploader.deviceId : null, input.signature ?? null, signatureState,
      lens.topic, lens.intent, lens.severity, lens.sentiment, lens.signalSuggested, isDemo, clampTime(input.createdAt)]);
  if (!row) return { post: await db.one('SELECT id, seq FROM posts WHERE id = $1', [input.id]), created: false };

  if (input.visibility === 'PUBLIC') {
    const { recordMentions } = await import('./accountability.js');
    await recordMentions(db, { id: row.id, authorId: uploader?.userId ?? null, content: input.content, visibility: input.visibility, topic: lens.topic, intent: lens.intent,
      severity: lens.severity, place: input.place ?? null, replyTo: input.replyTo ?? null });
  }
  if (input.visibility === 'PUBLIC' && !input.replyTo) {
    await publish(db, 'post.created', {
      id: row.id, content: input.content, topic: lens.topic, intent: lens.intent, severity: lens.severity,
      sentiment: lens.sentiment, signalSuggested: lens.signalSuggested, place: input.place ?? null, viaMesh: relayed,
    }, { live: { audience: 'admin' } });
  }
  return { post: row, created: true, lens };
}

/** SQL fragment that renders posts for a viewer ($1 = viewer id or null). */
export const POST_SELECT = `
  SELECT p.id, p.seq, p.content, p.visibility, p.reply_to, p.repost_of, p.media_url, p.place, p.lat, p.lng,
    p.via_mesh, p.hop_count, p.signature_state, p.topic, p.intent, p.severity, p.sentiment, p.signal_suggested,
    p.is_demo, p.created_at, p.author_device_id,
    u.id AS author_id, u.handle AS author_handle, u.display_name AS author_name, u.role AS author_role,
    p.entity_id AS account_id, p.ai_drafted, ae.name AS account_name, ae.handle AS account_handle, ae.kind AS account_kind,
    COALESCE(NULLIF(p.author_label,''), 'Mesh ' || right(p.author_device_id, 4)) AS author_label,
    (SELECT count(*) FROM likes l WHERE l.post_id = p.id)::int AS like_count,
    (SELECT count(*) FROM posts r WHERE r.reply_to = p.id AND r.deleted_at IS NULL)::int AS reply_count,
    (SELECT count(*) FROM posts r WHERE r.repost_of = p.id AND r.deleted_at IS NULL)::int AS repost_count,
    EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = $1) AS liked,
    EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.id AND b.user_id = $1) AS bookmarked,
    (SELECT s.case_id FROM signals s WHERE s.post_id = p.id LIMIT 1) AS case_id
  FROM posts p LEFT JOIN users u ON u.id = p.author_id LEFT JOIN entities ae ON ae.id = p.entity_id`;

/** Visibility + block filter for a viewer ($1). */
export const POST_VISIBLE = `
  p.deleted_at IS NULL
  AND (p.visibility = 'PUBLIC' OR p.author_id = $1
       OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followee_id = p.author_id))
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = $1 AND b.blocked_id = p.author_id)
                                          OR (b.blocker_id = p.author_id AND b.blocked_id = $1))`;

export function shapePost(r) {
  return {
    id: r.id, seq: r.seq, content: r.content, visibility: r.visibility,
    replyTo: r.reply_to, repostOf: r.repost_of, mediaUrl: r.media_url,
    place: r.place, lat: r.lat, lng: r.lng,
    // a reply written as an account shows the account, not the person who pressed send
    author: r.account_id
      ? { id: r.author_id, handle: r.account_handle, name: r.account_name, verified: true, account: { id: r.account_id, kind: r.account_kind }, aiDrafted: r.ai_drafted }
      : r.author_id
      ? { id: r.author_id, handle: r.author_handle, name: r.author_name, verified: r.author_role === 'VERIFIED' || r.author_role === 'ADMIN' }
      : { id: null, handle: `mesh_${String(r.author_device_id ?? '').slice(-4)}`, name: r.author_label, verified: false, unclaimed: true },
    viaMesh: r.via_mesh, hopCount: r.hop_count, signature: r.signature_state,
    lens: { topic: r.topic, intent: r.intent, severity: r.severity, sentiment: r.sentiment, signalSuggested: r.signal_suggested },
    counts: { likes: r.like_count, replies: r.reply_count, reposts: r.repost_count },
    viewer: { liked: r.liked, bookmarked: r.bookmarked },
    caseId: r.case_id, isDemo: r.is_demo, createdAt: r.created_at,
  };
}
