import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { analyze, maxSeverity, INDUSTRIES } from '../src/intelligence/lens.js';
import { detectPeaks, haversineKm, median, momentum } from '../src/intelligence/peaks.js';
import { confidenceFor, pickCase } from '../src/intelligence/aggregate.js';
import { canTransition, transitionDenied, CASE_STATUSES, TRANSITIONS } from '../src/cases/stateMachine.js';
import { canonicalPostPayload, hmacHex, safeEqual, verifyDeviceSignature } from '../src/lib/crypto.js';
import { backoffMs } from '../src/realtime/webhooks.js';
import { assertSafeTarget, isPrivateAddress } from '../src/lib/egress.js';

test('lens: hazard post suggests a signal, everyday post does not', () => {
  const flood = analyze('Water level rising fast at the lower crossing, trail flooded');
  assert.equal(flood.topic, 'ENVIRONMENT');
  assert.equal(flood.intent, 'WARNING');
  assert.ok(['HIGH', 'CRITICAL'].includes(flood.severity));
  assert.equal(flood.signalSuggested, true);

  const chat = analyze('Sunrise from the ridge was incredible today');
  assert.equal(chat.topic, 'GENERAL');
  assert.equal(chat.signalSuggested, false);
  assert.ok(chat.sentiment > 0);
});

test('lens: questions and praise are never escalated', () => {
  const q = analyze('Is the bridge open today?');
  assert.equal(q.intent, 'QUESTION');
  assert.equal(q.severity, 'LOW');
  const praise = analyze('Thank you, the new road is great');
  assert.notEqual(praise.severity, 'CRITICAL');
});

test('lens: deterministic and version-tagged', () => {
  const a = analyze('Pothole on the road near the station, please fix');
  const b = analyze('Pothole on the road near the station, please fix');
  assert.deepEqual(a, b);
  assert.match(a.engine, /^nexa-lens-rules-v\d+$/);
  assert.equal(INDUSTRIES.length, 9);
  assert.equal(maxSeverity('LOW', 'HIGH'), 'HIGH');
  assert.equal(maxSeverity('CRITICAL', 'HIGH'), 'CRITICAL');
});

test('peaks: flags a real spike, ignores noise and tiny jumps', () => {
  const flat = [1, 1, 2, 1, 1, 2, 1, 1, 14, 1];
  const flags = detectPeaks(flat, { window: 6 });
  assert.equal(flags[8].peak, true);
  assert.ok(flags[8].z > 2.5);
  assert.equal(flags.filter((f) => f.peak).length, 1);
  // 0 → 2 is anomalous in z terms but below the minimum voice count
  assert.equal(detectPeaks([0, 0, 0, 0, 2]).at(-1).peak, false);
  // not enough history → never a peak
  assert.equal(detectPeaks([50])[0].peak, false);
});

test('peaks: helpers', () => {
  assert.equal(momentum(0, 0), 0);
  assert.equal(momentum(5, 0), 1);
  assert.equal(momentum(15, 10), 0.5);
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  const d = haversineKm({ lat: 13.0827, lng: 80.2707 }, { lat: 12.9716, lng: 77.5946 });
  assert.ok(d > 280 && d < 300, `Chennai→Bengaluru ≈ 290km, got ${d}`);
});

test('aggregation: joins nearby same-category case, never across categories', () => {
  const sig = { category: 'INFRASTRUCTURE', lat: 10.0889, lng: 77.0595, place: 'Lower Crossing' };
  const near = { id: 'near', category: 'INFRASTRUCTURE', lat: 10.0900, lng: 77.0600, place: '' };
  const far = { id: 'far', category: 'INFRASTRUCTURE', lat: 10.2, lng: 77.2, place: '' };
  const other = { id: 'other', category: 'TRANSPORT', lat: 10.0889, lng: 77.0595, place: 'Lower Crossing' };
  assert.equal(pickCase(sig, [far, other, near], { radiusKm: 3 }).id, 'near');
  assert.equal(pickCase(sig, [far, other], { radiusKm: 3 }), null);
  // no coordinates → exact place-name match
  const noGeo = { category: 'TOURISM', lat: null, lng: null, place: 'Summit Ridge' };
  assert.equal(pickCase(noGeo, [{ id: 'r', category: 'TOURISM', lat: null, lng: null, place: ' summit ridge ' }]).id, 'r');
  assert.equal(pickCase(noGeo, [{ id: 'x', category: 'TOURISM', lat: null, lng: null, place: 'Elsewhere' }]), null);
});

test('aggregation: confidence grows with independent voices', () => {
  assert.equal(confidenceFor(1), 'LOW');
  assert.equal(confidenceFor(2), 'MEDIUM');
  assert.equal(confidenceFor(5), 'HIGH');
});

test('state machine: every transition target is a known status', () => {
  for (const [from, tos] of Object.entries(TRANSITIONS)) {
    assert.ok(CASE_STATUSES.includes(from));
    for (const to of tos) assert.ok(CASE_STATUSES.includes(to), `${from}→${to}`);
  }
  assert.ok(canTransition('ACTION_TAKEN', 'RESOLVED'));
  assert.ok(!canTransition('DETECTED', 'RESOLVED'), 'cannot skip straight to resolved');
});

test('state machine: permissions', () => {
  assert.equal(transitionDenied({ from: 'ROUTED', to: 'ACKNOWLEDGED', actorRole: 'VERIFIED', isRoutedEntity: true }), null);
  assert.match(transitionDenied({ from: 'ROUTED', to: 'ACKNOWLEDGED', actorRole: 'VERIFIED', isRoutedEntity: false }), /routed organisation/);
  assert.match(transitionDenied({ from: 'RESOLVED', to: 'CLOSED', actorRole: 'VERIFIED', isRoutedEntity: true }), /routed organisation|admin/);
  assert.equal(transitionDenied({ from: 'RESOLVED', to: 'CLOSED', actorRole: 'ADMIN' }), null);
  assert.match(transitionDenied({ from: 'DETECTED', to: 'RESOLVED', actorRole: 'ADMIN' }), /can't move/);
  assert.match(transitionDenied({ from: 'DETECTED', to: 'NOPE', actorRole: 'ADMIN' }), /Unknown/);
  assert.ok(transitionDenied({ from: 'ROUTED', to: 'ACKNOWLEDGED', actorRole: 'USER', isRoutedEntity: true }));
});

test('crypto: device ECDSA signatures (Android Keystore format) verify', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const payload = canonicalPostPayload({ id: 'p1', senderId: 'dev-1', timestamp: 1700000000000, content: 'hello mesh' });
  assert.equal(payload, 'nexa-post-v1|p1|dev-1|1700000000000|hello mesh');
  const sig = sign('sha256', Buffer.from(payload), privateKey).toString('base64'); // DER, like SHA256withECDSA
  assert.equal(verifyDeviceSignature(spki, payload, sig), true);
  assert.equal(verifyDeviceSignature(spki, payload.replace('hello', 'HELLO'), sig), false);
  assert.equal(verifyDeviceSignature('not-a-key', payload, sig), false);
});

test('crypto: webhook HMAC + constant-time compare', () => {
  const h = hmacHex('whsec_x', '{"a":1}');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(safeEqual(h, hmacHex('whsec_x', '{"a":1}')));
  assert.ok(!safeEqual(h, hmacHex('whsec_y', '{"a":1}')));
  assert.ok(!safeEqual('a', 'ab'));
});

test('webhooks: backoff grows and is capped', () => {
  for (let i = 0; i < 20; i++) {
    const b = backoffMs(i);
    assert.ok(b >= Math.min(2 ** i * 1000, 900000) / 2 && b <= Math.min(2 ** i * 1000, 900000));
  }
});

test('egress guard: private and loopback targets are blocked unless allowed', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
  await assert.rejects(assertSafeTarget('http://169.254.169.254/latest', { allowPrivate: false }), /private/);
  await assert.rejects(assertSafeTarget('file:///etc/passwd', { allowPrivate: true }), /http/);
  assert.ok(await assertSafeTarget('http://127.0.0.1:9/x', { allowPrivate: true }));
});
