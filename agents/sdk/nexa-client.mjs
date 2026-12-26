// NEXA Agent Connect client — zero dependencies (Node 20+).
// Handles the client-credentials token, Graph API calls and webhook signature checks.
import { createHmac, timingSafeEqual } from 'node:crypto';

export class NexaClient {
  /**
   * @param {object} o
   * @param {string} o.baseUrl       e.g. http://localhost:8080
   * @param {string} o.clientId      nxs_… (Supreme) · nxi_… (Industry) · nxc_… (organisation agent)
   * @param {string} o.clientSecret  nxk_…
   * @param {string} [o.scope]       optional space-separated subset of the app's scopes
   */
  constructor({ baseUrl, clientId, clientSecret, scope, fetchImpl = fetch }) {
    if (!baseUrl || !clientId || !clientSecret) throw new Error('NexaClient needs baseUrl, clientId and clientSecret');
    Object.assign(this, { baseUrl: baseUrl.replace(/\/$/, ''), clientId, clientSecret, scope, fetchImpl });
    this.token = null;
    this.expiresAt = 0;
  }

  async accessToken() {
    if (this.token && Date.now() < this.expiresAt - 60_000) return this.token;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret });
    if (this.scope) body.set('scope', this.scope);
    const res = await this.fetchImpl(`${this.baseUrl}/oauth/token`, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new NexaError(res.status, json?.error?.code ?? 'AUTH', json?.error?.message ?? 'Token request failed');
    this.token = json.access_token;
    this.expiresAt = Date.now() + json.expires_in * 1000;
    this.grantedScopes = json.scope.split(' ').filter(Boolean);
    return this.token;
  }

  async request(method, path, body, retried = false, { raw = false, attempt = 0 } = {}) {
    const res = await this.fetchImpl(`${this.baseUrl}/graph/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) { this.token = null; return this.request(method, path, body, true, { raw }); }
    if (res.status === 429 && attempt < 4) {
      // back off as the server asks (Retry-After), growing each time
      const wait = Math.max(Number(res.headers.get('retry-after') ?? 0) * 1000, 1000 * 2 ** attempt);
      await new Promise((r) => setTimeout(r, Math.min(wait, 30000)));
      return this.request(method, path, body, retried, { raw, attempt: attempt + 1 });
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) throw new NexaError(res.status, json?.error?.code ?? 'ERROR', json?.error?.message ?? `HTTP ${res.status}`);
    // Graph endpoints wrap their payload as { data: … } inside the standard envelope.
    if (raw) return json.data;
    return json.data?.data !== undefined ? json.data.data : json.data;
  }

  me() { return this.request('GET', '/me'); }
  cases({ status, limit = 50, unrouted, category } = {}) {
    const p = new URLSearchParams({ limit: String(limit) });
    if (status) p.set('status', status);
    if (unrouted !== undefined) p.set('unrouted', String(unrouted));
    if (category) p.set('category', category);
    return this.request('GET', `/cases?${p}`);
  }
  case(id) { return this.request('GET', `/cases/${encodeURIComponent(id)}`); }
  signals(since) { return this.request('GET', `/signals${since ? `?since=${encodeURIComponent(since)}` : ''}`); }
  pulse(window = '7d') { return this.request('GET', `/insights/pulse?window=${window}`); }
  responsiveness() { return this.request('GET', '/insights/responsiveness'); }
  myRecommendations() { return this.request('GET', '/recommendations'); }
  setWebhook(url, events, queryUrl) { return this.request('PUT', '/me/webhook', { url, events, ...(queryUrl !== undefined ? { queryUrl } : {}) }); }

  /** Internal analysis on a case timeline (never public, labelled as AI). */
  analyze(caseId, { summary, findings = {}, confidence = 'MEDIUM', model }) {
    return this.request('POST', `/cases/${encodeURIComponent(caseId)}/analysis`, { summary, findings, confidence, model });
  }

  /**
   * Propose an action. Nothing happens until a human approves it.
   * Organisation: RESPONSE {text} · ACTION {text} · STATUS_CHANGE {to} · NOTE {text}
   * Industry:     NOTE {text} · ROUTE {entityId in the same industry}
   * Supreme:      all of the above + REOPEN
   */
  recommend(caseId, { kind, summary, reason = '', payload = {}, evidence = [], confidence = 'MEDIUM' }) {
    return this.request('POST', `/cases/${encodeURIComponent(caseId)}/recommendations`, { kind, summary, reason, payload, evidence, confidence });
  }

  // Industry AI (one per account): tags, related posts, replies, surveys, reports, briefs, audit
  mentions(status = 'open') { return this.request('GET', `/mentions?status=${status}`); }
  feed(since = 0) { return this.request('GET', `/feed?since=${since}`); }
  /** Draft a public reply under the account's name (published when the account approves, or at once with autopublish). */
  proposeReply(postId, { text, summary, reason, confidence } = {}) {
    return this.request('POST', `/posts/${postId}/replies`, { text, summary, reason, confidence }, false, { raw: true });
  }
  surveys() { return this.request('GET', '/surveys'); }
  /** survey = { title, description?, questions: [{type: CHOICE|RATING|TEXT, text, options?}], audience?: {caseId?|place?}, closesInDays? } */
  proposeSurvey(survey, reason = '') { return this.request('POST', '/surveys', { survey, reason }); }
  surveyResults(id) { return this.request('GET', `/surveys/${id}/results`); }
  /** The numbers a report for the last `days` would carry, without sending one. */
  reportPreview(days = 7) { return this.request('GET', `/reports/preview?days=${days}`); }
  submitReport({ days = 7, narrative = '' } = {}) { return this.request('POST', '/reports', { days, narrative }); }
  reports(entityId) { return this.request('GET', `/reports${entityId ? `?entityId=${entityId}` : ''}`); }
  briefs() { return this.request('GET', '/briefs'); }
  audits(entityId) { return this.request('GET', `/audits${entityId ? `?entityId=${entityId}` : ''}`); }

  // Supreme: accountability
  accountability(days = 30) { return this.request('GET', `/accountability?days=${days}`); }
  reviewReport(id, review) { return this.request('POST', `/reports/${id}/review`, review); }
  sendBrief({ entityId, days = 7, summary, note } = {}) { return this.request('POST', '/briefs', { entityId, days, summary, note }); }
  runAudit() { return this.request('POST', '/audits/run', {}); }

  // Industry + Supreme
  posts(since = 0) { return this.request('GET', `/posts?since=${since}`); }
  entities() { return this.request('GET', '/entities'); }
  /** Industry algorithms. Industry apps: their own industry. Supreme: industry name or 'ALL' (default). */
  intelligence({ window = '7d', industry } = {}) {
    return this.request('GET', `/intelligence?window=${window}${industry ? `&industry=${industry}` : ''}`);
  }

  // Supreme only
  systemOverview() { return this.request('GET', '/system/overview'); }
  audit() { return this.request('GET', '/audit'); }
  /** Every sweepable resource, its size, this app's coverage, and what is excluded. */
  sweepManifest() { return this.request('GET', '/sweep'); }
  /** One page: { data, nextCursor, done, pass }. */
  sweepPage(resource, { cursor = '', limit = 500 } = {}) {
    return this.request('GET', `/sweep/${encodeURIComponent(resource)}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, false, { raw: true });
  }
  /** Walk a whole resource: for await (const page of client.sweep('posts')) … */
  async *sweep(resource, { limit = 500 } = {}) {
    let cursor = '';
    for (;;) {
      const page = await this.sweepPage(resource, { cursor, limit });
      yield page;
      if (page.done) return;
      cursor = page.nextCursor;
    }
  }
}

export class NexaError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** Verify `x-nexa-signature-256: sha256=<hex>` against the raw request body. */
export function verifySignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(String(header));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Reads a request body as a Buffer (needed for signature checks). */
export function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Loads KEY=VALUE lines from a .env file if present (no dependency on dotenv). */
export async function loadEnv(path) {
  const { readFile } = await import('node:fs/promises');
  try {
    for (const line of (await readFile(path, 'utf8')).split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* optional */ }
}
