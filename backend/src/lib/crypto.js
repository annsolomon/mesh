import { createHash, createHmac, randomBytes, timingSafeEqual, createPublicKey, verify } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomToken = (prefix, bytes = 32) => `${prefix}${randomBytes(bytes).toString('base64url')}`;
export const hmacHex = (secret, body) => createHmac('sha256', secret).update(body).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The exact string a phone signs for a mesh post (must match
 * NexaApp domain/security/CanonicalPayload.kt). hop/ttl are excluded
 * because relays legitimately change them.
 */
export const canonicalPostPayload = (p) => `nexa-post-v1|${p.id}|${p.senderId}|${p.timestamp}|${p.content}`;

/** Verify an Android Keystore SHA256withECDSA (DER) signature against a base64 SPKI public key. */
export function verifyDeviceSignature(publicKeyB64, payload, signatureB64) {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    return verify('sha256', Buffer.from(payload, 'utf8'), key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}
