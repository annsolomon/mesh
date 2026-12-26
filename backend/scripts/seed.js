// NEXA demo seed. Everything written here is flagged is_demo = true and is shown
// with a DEMO label in the app and consoles. Safe to re-run:
//   npm run seed            → seeds only if no demo data exists
//   npm run seed -- --reset → removes previous demo data first
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { migrate } from '../src/db/migrate.js';
import { one, pool, q, tx } from '../src/db/pool.js';
import { createPost } from '../src/services/posts.js';
import { createSignal } from '../src/routes/civic.js';
import { addEvent, postEntityUpdate, recordFeedback, routeCase, transition } from '../src/services/cases.js';
import { AGENT_SCOPES, createApp, INDUSTRY_SCOPES, SUPREME_SCOPES } from '../src/services/agentApps.js';
import { answerSurvey, createSurvey, replyAsAccount, runAudit, sendAllBriefs, submitReport } from '../src/services/accountability.js';

const DEMO_PASSWORD = 'nexa-demo-123';
const H = 3600_000;
const now = Date.now();
const ago = (h) => now - h * H;
const log = (...a) => console.log('[seed]', ...a);

// Western Ghats demo region (fictional places around real-ish coordinates)
const PLACES = {
  lower: { place: 'Lower Crossing', lat: 10.0889, lng: 77.0595 },
  station: { place: 'Central Station Rd', lat: 13.0827, lng: 80.2707 },
  ridge: { place: 'Summit Ridge', lat: 10.0950, lng: 77.0680 },
  fork: { place: 'Western Trail Fork', lat: 10.0921, lng: 77.0550 },
  depot: { place: 'Route 17 Depot', lat: 13.0674, lng: 80.2376 },
};

async function reset() {
  await tx(async (db) => {
    await db.q(`DELETE FROM agent_apps WHERE owner_id IN (SELECT id FROM users WHERE is_demo) OR name LIKE 'DEMO %'`);
    await db.q('DELETE FROM cases WHERE is_demo');
    await db.q('DELETE FROM signals WHERE is_demo');
    await db.q('DELETE FROM posts WHERE is_demo');
    await db.q('UPDATE users SET entity_id = NULL WHERE is_demo');
    await db.q('DELETE FROM entities WHERE is_demo');
    await db.q('DELETE FROM devices WHERE user_id IN (SELECT id FROM users WHERE is_demo)');
    await db.q('DELETE FROM users WHERE is_demo');
  });
  log('previous demo data removed');
}

async function user(db, handle, name, bio, role = 'USER', hash) {
  return db.one(`INSERT INTO users (handle, display_name, email, password_hash, role, bio, is_demo)
    VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id, handle, display_name`, [handle, name, `${handle}@demo.nexa.local`, hash, role, bio]);
}

async function main() {
  await migrate({ log: () => {} });
  if (process.argv.includes('--reset')) await reset();
  if (await one('SELECT 1 FROM users WHERE is_demo LIMIT 1')) {
    log('demo data already present (use --reset to rebuild)');
    return;
  }
  const admin = await one(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY created_at LIMIT 1`)
    ?? await one(`INSERT INTO users (handle, display_name, email, password_hash, role) VALUES ('nexa_admin','NEXA Admin','admin@nexa.local',$1,'ADMIN') RETURNING id`,
      [await bcrypt.hash('nexa-admin-123', 11)]);
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const out = await tx(async (db) => {
    // ── people ─────────────────────────────────────────────────────────
    const P = {
      tony: await user(db, 'tony', 'Tony', 'Trail runner. Western Ghats every weekend.', 'USER', hash),
      anna: await user(db, 'anna', 'Anna', 'Photographer · asks a lot of questions', 'USER', hash),
      rahul: await user(db, 'rahul', 'Rahul', 'Civil engineer, weekend hiker', 'USER', hash),
      maya: await user(db, 'maya', 'Maya', 'Field volunteer. Mesh relay enthusiast.', 'USER', hash),
      arjun: await user(db, 'arjun', 'Arjun', 'Commutes on Route 17', 'USER', hash),
    };
    const voices = [];
    const names = ['Kavya', 'Imran', 'Lakshmi', 'Deepak', 'Fatima', 'Suresh', 'Priya', 'Joseph', 'Meena', 'Vikram', 'Nisha', 'Ravi', 'Asha', 'Karthik', 'Divya', 'Farhan'];
    for (const [i, n] of names.entries()) voices.push(await user(db, `citizen_${String(i + 1).padStart(2, '0')}`, n, 'Community member', 'USER', hash));
    const everyone = [...Object.values(P), ...voices];

    // ── verified organisations + operators ──────────────────────────────
    const org = async (handle, person, name, industry, area, desc, kind = 'ORGANIZATION', tag = null) => {
      const op = await user(db, handle, person, `Operator · ${name}`, 'VERIFIED', hash);
      const e = await db.one(`INSERT INTO entities (name, industry, kind, description, service_area, website, status, owner_id, is_demo, verified_at, review_note, handle)
        VALUES ($1,$2,$3,$4,$5,'',$6,$7,true,now(),'DEMO VERIFIED ENTITY',$8) RETURNING *`,
        [name, industry, kind, desc, area, 'VERIFIED', op.id, tag]);
      await db.q('UPDATE users SET entity_id = $1 WHERE id = $2', [e.id, op.id]);
      return { op, e };
    };
    const infra = await org('infra_ops', 'Infra Desk', 'DEMO Infrastructure Response Org', 'INFRASTRUCTURE', 'Western Ghats + city', 'Roads, bridges and drainage (demo organisation).', 'GOVERNMENT', 'cityinfra');
    const transport = await org('route_ops', 'Route Desk', 'DEMO Regional Transport Operator', 'TRANSPORT', 'City bus network', 'City buses incl. Route 17 (demo organisation).', 'COMPANY', 'citybus');
    const tourism = await org('trail_ops', 'Trail Desk', 'DEMO Western Ghats Tourism Authority', 'TOURISM', 'Western Ghats', 'Trails, signage and visitor safety (demo organisation).', 'GOVERNMENT', 'ghatstourism');
    const ward = await org('ward_office', 'Ward 12 Office', 'DEMO Ward 12 Councillor', 'GOVERNANCE', 'Lower Crossing, Western Trail Fork', 'Elected ward representative (demo account).', 'REPRESENTATIVE', 'ward12');
    // one pending application so the admin review queue isn't empty
    const applicant = await user(db, 'green_ngo', 'Green Watch', 'Applying as an environment NGO', 'USER', hash);
    await db.q(`INSERT INTO entities (name, industry, kind, handle, description, service_area, owner_id, is_demo) VALUES ('DEMO Green Watch NGO','ENVIRONMENT','NGO','greenwatch','River and flood monitoring volunteers','Western Ghats',$1,true)`, [applicant.id]);

    // ── devices (for mesh provenance) ───────────────────────────────────
    const dev = {};
    for (const k of ['tony', 'maya', 'rahul']) {
      dev[k] = `demo-dev-${k}`;
      await db.q(`INSERT INTO devices (id, user_id, platform, app_version) VALUES ($1,$2,'android','demo')`, [dev[k], P[k].id]);
    }
    for (const k of ['tony', 'anna', 'rahul', 'maya']) await db.q('INSERT INTO follows VALUES ($1,$2) ON CONFLICT DO NOTHING', [P.arjun.id, P[k].id]);
    for (const k of ['anna', 'rahul', 'maya', 'arjun']) await db.q('INSERT INTO follows VALUES ($1,$2) ON CONFLICT DO NOTHING', [P.tony.id, P[k].id]);

    const post = async (author, content, hoursAgo, extra = {}) => {
      const id = randomUUID();
      const r = await createPost(db, { id, content, visibility: 'PUBLIC', createdAt: Math.round(ago(hoursAgo)), ...extra },
        { userId: author.id, deviceId: extra.uploaderDevice ?? null }, { isDemo: true });
      return { id, ...r };
    };

    // ── background chatter across 7 days (1–3 voices an hour, some hours quiet) ──
    const chatter = [
      'Sunrise from the ridge was incredible today',
      'Found a great campsite near the ridge, very clean',
      'Does anyone know whether the eastern route is open?',
      'Metro was on time this morning, nice',
      'New library hours at the college are great for students',
      'Market prices for vegetables went up again this week',
      'Lovely rain in the evening, trees look so green',
      'Anyone up for a photography walk this weekend?',
      'The school near our ward finally got a new teacher',
      'Traffic near the station is heavy tonight',
      'Clinic on 2nd street is open late now, thank you',
      'Beach cleanup was fun, great turnout',
    ];
    let n = 0;
    for (let h = 168; h > 6; h -= 1) {
      const k = (h * 7) % 5;              // deterministic, uneven volume
      for (let j = 0; j < (k === 0 ? 0 : k === 4 ? 2 : 1); j++) {
        const a = everyone[(h * 3 + j) % everyone.length];
        await post(a, chatter[(h + j) % chatter.length], h - j * 0.2);
        n++;
      }
    }
    // likes + replies (engagement exists, but ranking/pulse never use it)
    const sunrise = await post(P.maya, 'Sunrise from the ridge was unreal. Worth the 4am start.', 30, PLACES.ridge);
    for (const v of voices.slice(0, 12)) await db.q('INSERT INTO likes (user_id, post_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [v.id, sunrise.id]);

    // ── the peak: many distinct voices about flooding ~2-3h ago ──────────
    const flood = [];
    const floodTexts = [
      'Water level rising fast at the lower crossing, trail flooded',
      'Three groups turned around because of rising water at Lower Crossing',
      'Flooding near the lower crossing, please avoid the trail today',
      'Water is over the path at Lower Crossing, dangerous for kids',
      'Heavy rain and the crossing is flooded again',
    ];
    for (let i = 0; i < 14; i++) {
      const a = [P.anna, P.rahul, ...voices][i];
      flood.push(await post(a, floodTexts[i % floodTexts.length], 2.4 - i * 0.03, PLACES.lower));
    }

    // mesh-relayed post: Maya had no Internet; Tony's phone uploaded it later
    await post(P.maya, 'Trail conditions have changed near the western crossing. Water rising.', 3.5,
      { ...PLACES.lower, senderId: dev.maya, hopCount: 2, uploaderDevice: dev.tony, authorLabel: 'Maya' });

    const sys = { type: 'SYSTEM', label: 'NEXA' };
    const adm = { type: 'ADMIN', role: 'ADMIN', userId: admin.id, label: 'NEXA Admin' };
    const ent = (o) => ({ type: 'ENTITY', role: 'ADMIN', userId: o.op.id, entityId: o.e.id, label: o.e.name });
    const signalFrom = async (p, author, title, category, severity, loc) => {
      const r = await createSignal(db, { id: randomUUID(), postId: p.id, category, severity, title, summary: '', place: loc.place, lat: loc.lat, lng: loc.lng, visibility: 'PUBLIC' },
        { userId: author.id }, { isDemo: true });
      return r.signal.case_id;
    };

    // ── CASE A: bridge — full loop, partially resolved, community says "no" → reopen suggested ──
    const bridgeTexts = ['Bridge near Lower Crossing looks damaged after heavy rain', 'The bridge railing looks damaged again', 'Bridge at the crossing is shaking, planks are broken', 'Is the bridge at Lower Crossing safe? railing is broken', 'Bridge damage near the lower crossing is getting worse'];
    const bridgeAuthors = [P.tony, P.rahul, P.anna, voices[3], voices[4]];
    let caseA;
    for (const [i, t] of bridgeTexts.entries()) {
      const p = await post(bridgeAuthors[i], t, 50 - i * 2, PLACES.lower);
      caseA = await signalFrom(p, bridgeAuthors[i], 'Possible bridge damage near Lower Crossing', 'INFRASTRUCTURE', 'HIGH', PLACES.lower);
    }
    await addEvent(db, caseA, { kind: 'AI_ANALYSIS', actorType: 'AGENT', actorLabel: 'DEMO Infrastructure Agent', message: '5 independent reports describe structural damage to the same bridge. Field inspection recommended before declaring the route safe.', data: { confidence: 'MEDIUM', demo: true } });
    await routeCase(db, caseA, infra.e.id, adm, { note: 'infrastructure match' });
    await postEntityUpdate(db, caseA, 'RESPONSE', 'Acknowledged. An inspection team has been requested for the Lower Crossing bridge.', ent(infra));
    await transition(db, caseA, 'IN_PROGRESS', ent(infra), { message: 'Inspection under way' });
    await postEntityUpdate(db, caseA, 'ACTION', 'Temporary planks and a warning sign installed; full repair scheduled.', ent(infra));
    await transition(db, caseA, 'ACTION_TAKEN', ent(infra));
    await transition(db, caseA, 'PARTIALLY_RESOLVED', ent(infra), { message: 'Temporary repair completed — full repair pending' });
    await recordFeedback(db, caseA, P.tony.id, 'NO', 'Still wobbling this morning');
    await recordFeedback(db, caseA, P.rahul.id, 'PARTIAL', 'Better, not fixed');
    await recordFeedback(db, caseA, voices[3].id, 'NO', '');
    await recordFeedback(db, caseA, voices[4].id, 'NO', 'Planks moved again');

    // ── CASE B: station road — resolved, community confirms ─────────────
    const roadTexts = ['Huge pothole on the road outside the station, bikes are falling', 'The road near the station is broken, please fix', 'Pothole outside the station caused an accident today'];
    let caseB;
    for (const [i, t] of roadTexts.entries()) {
      const a = [P.arjun, voices[6], voices[7]][i];
      const p = await post(a, t, 140 - i * 3, PLACES.station);
      caseB = await signalFrom(p, a, 'Road damage outside Central Station', 'INFRASTRUCTURE', 'MODERATE', PLACES.station);
    }
    await routeCase(db, caseB, infra.e.id, adm);
    await postEntityUpdate(db, caseB, 'RESPONSE', 'Received. Crew assigned for Central Station Rd.', ent(infra));
    await transition(db, caseB, 'IN_PROGRESS', ent(infra));
    await postEntityUpdate(db, caseB, 'ACTION', 'Pothole filled and resurfaced.', ent(infra));
    await transition(db, caseB, 'ACTION_TAKEN', ent(infra));
    await transition(db, caseB, 'RESOLVED', ent(infra), { message: 'Repair completed' });
    for (const v of [P.arjun, voices[6], voices[7]]) await recordFeedback(db, caseB, v.id, 'YES', '');

    // ── CASE C: flooding — many voices, nobody has responded yet ("unheard") ──
    let caseC;
    for (const [i, f] of flood.slice(0, 6).entries()) {
      const a = [P.anna, P.rahul, ...voices][i];
      caseC = await signalFrom(f, a, 'Possible flooding at Lower Crossing', 'ENVIRONMENT', 'HIGH', PLACES.lower);
    }

    // ── CASE D: Route 17 — routed, agent drafted a response awaiting human approval ──
    let caseD;
    for (const [i, a] of [P.arjun, voices[8], voices[9]].entries()) {
      const p = await post(a, 'Bus route 17 is blocked by flooding again, buses not running', 20 - i, PLACES.depot);
      caseD = await signalFrom(p, a, 'Route 17 disrupted by flooding', 'TRANSPORT', 'HIGH', PLACES.depot);
    }
    await routeCase(db, caseD, transport.e.id, adm);

    // ── CASE E: missing signage — acknowledged, in progress ─────────────
    const pE = await post(P.maya, 'Signboard missing at the western trail fork, people keep getting lost. Please fix', 70, PLACES.fork);
    const caseE = await signalFrom(pE, P.maya, 'Missing signage at Western Trail Fork', 'TOURISM', 'MODERATE', PLACES.fork);
    await routeCase(db, caseE, tourism.e.id, adm);
    await postEntityUpdate(db, caseE, 'RESPONSE', 'Thanks — new signboards are being fabricated.', ent(tourism));
    await transition(db, caseE, 'IN_PROGRESS', ent(tourism));

    // ── Agent Connect demo apps (credentials written to a gitignored file) ──
    const infraAgent = await createApp(db, { kind: 'AGENT', entityId: infra.e.id, ownerId: infra.op.id, name: 'DEMO Infrastructure Agent', scopes: AGENT_SCOPES });

    // ── tags, a survey and a report, so the account pages have something to show ──
    const tagged = await post(P.maya, '@cityinfra the drain near the school is overflowing again, please fix it before the rain', 30);
    await post(P.anna, '@ward12 streetlights on our lane at Lower Crossing have been off for a week, it is unsafe at night', 6);
    const praise = await post(P.rahul, 'Thank you @citybus for restoring Route 17 so quickly!', 3);
    await replyAsAccount(db, { entityId: transport.e.id, postId: praise.id, text: 'Thanks Rahul — the depot team worked through the night. Route 17 runs every 12 minutes again.', userId: transport.op.id });
    await post(P.tony, '@ghatstourism the signboard at the trail fork fell down, visitors are getting lost', 9);
    await post(P.arjun, '@cityinfra is anyone checking the bridge railing near Lower Crossing? It looks loose', 14);
    await db.q(`INSERT INTO recommendations (entity_id, post_id, app_id, source, kind, summary, reason, payload, confidence, risk)
      VALUES ($1,$2,$3,'AGENT','REPLY','Reply to the drain complaint','Tagged 30 h ago, looks like a real problem, no reply yet',$4,'MEDIUM','HIGH')`,
      [infra.e.id, tagged.id, infraAgent.app.id, { postId: tagged.id, text: 'Thanks for flagging this. A drainage crew is booked for tomorrow morning; we will post an update here.' }]);
    const wardSurvey = await createSurvey(db, ward.e.id, {
      title: 'What should Ward 12 fix first?', description: 'Your answer shapes next month\'s ward work plan.',
      questions: [
        { type: 'CHOICE', text: 'Pick the most urgent problem', options: ['Streetlights', 'Drainage', 'Roads', 'Garbage'] },
        { type: 'RATING', text: 'How safe do you feel walking at night (1–5)?' },
        { type: 'TEXT', text: 'Anything else?' },
      ],
    }, { source: 'ENTITY', userId: ward.op.id });
    await createSurvey(db, infra.e.id, {
      title: 'How are the road repairs in your area?', description: 'Tell the city works team what changed after the monsoon repairs.',
      questions: [
        { type: 'RATING', text: 'How is the road you use most (1–5)?' },
        { type: 'CHOICE', text: 'What still needs work?', options: ['Potholes', 'Drains', 'Footpaths', 'Nothing'] },
        { type: 'TEXT', text: 'Which street should we look at first?' },
      ],
    }, { source: 'AGENT', userId: infra.op.id });
    const picks = ['Streetlights', 'Drainage', 'Streetlights', 'Roads', 'Streetlights', 'Garbage', 'Drainage', 'Streetlights'];
    for (const [i, v] of voices.slice(0, picks.length).entries()) {
      await answerSurvey(db, wardSurvey.id, v.id, { q1: picks[i], q2: 1 + (i % 4), ...(i % 3 === 0 ? { q3: 'More lights near the bus stop please' } : {}) });
    }
    const transportAgent = await createApp(db, { kind: 'AGENT', entityId: transport.e.id, ownerId: transport.op.id, name: 'DEMO Transport Agent', scopes: ['cases:read', 'signals:read', 'insights:read', 'analysis:write', 'recommendations:write'] });
    const supreme = await createApp(db, { kind: 'SUPREME', ownerId: admin.id, name: 'DEMO Supreme Layer', scopes: SUPREME_SCOPES });
    const environmentIndustry = await createApp(db, { kind: 'INDUSTRY', industry: 'ENVIRONMENT', ownerId: admin.id, name: 'DEMO Environment Industry AI', scopes: INDUSTRY_SCOPES });

    // pending recommendations → the human-approval queues aren't empty
    await db.q(`INSERT INTO recommendations (case_id, app_id, source, kind, summary, reason, payload, evidence, confidence, risk)
      VALUES ($1,$2,'AGENT','RESPONSE','Publish a service disruption notice for Route 17','3 independent riders report the route blocked by flooding in the last 24h',
        $3,$4,'MEDIUM','HIGH')`,
      [caseD, transportAgent.app.id, { text: 'Route 17 is currently affected by flooding near the depot. Buses are diverted; field verification is under way.' }, JSON.stringify([{ type: 'signals', count: 3 }])]);
    await db.q(`INSERT INTO recommendations (case_id, app_id, source, kind, summary, reason, payload, evidence, confidence, risk)
      VALUES ($1,$2,'SUPREME','ROUTE','Route the Lower Crossing flooding case to an environment/infrastructure responder','6 independent voices, high severity, no official response yet; related bridge case open at the same place',
        $3,$4,'MEDIUM','HIGH')`,
      [caseC, supreme.app.id, { entityId: infra.e.id }, JSON.stringify([{ type: 'signals', count: 6 }, { type: 'related_case', caseId: caseA }])]);
    await addEvent(db, caseC, { kind: 'AI_ANALYSIS', actorType: 'SUPREME', actorLabel: 'DEMO Supreme Layer', message: 'Possible regional disruption pattern: flooding, bridge damage and a transport disruption reported in the same 72h window. Needs verification — no causal claim.', data: { relatedCases: [caseA, caseD], demo: true } });

    return { P, cases: { caseA, caseB, caseC, caseD, caseE }, n, creds: { infraAgent, transportAgent, environmentIndustry, supreme } };
  });

  // ── make timelines look like they happened over time (not all "just now") ──
  const spans = { caseA: [50, 1], caseB: [140, 90], caseC: [30, 2], caseD: [20, 10], caseE: [70, 40] };
  for (const [k, [from, to]] of Object.entries(spans)) {
    const id = out.cases[k];
    await q(`UPDATE case_events ce SET created_at = to_timestamp(($2::float8 - ($2::float8 - $3::float8) * (x.rn - 1) / GREATEST(x.cnt - 1, 1)) / 1000.0)
      FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn, count(*) OVER () AS cnt FROM case_events WHERE case_id = $1) x
      WHERE ce.id = x.id`, [id, ago(from), ago(to)]);
    await q(`UPDATE cases c SET created_at = to_timestamp($2::float8 / 1000.0),
        first_response_at = (SELECT min(created_at) FROM case_events WHERE case_id = c.id AND kind = 'RESPONSE'),
        resolved_at = CASE WHEN c.status IN ('RESOLVED','CLOSED') THEN (SELECT max(created_at) FROM case_events WHERE case_id = c.id AND kind = 'OUTCOME') END,
        updated_at = (SELECT max(created_at) FROM case_events WHERE case_id = c.id)
      WHERE id = $1`, [id, ago(from)]);
    await q('UPDATE signals SET created_at = LEAST(created_at, (SELECT created_at FROM posts WHERE posts.id = signals.post_id)) WHERE case_id = $1', [id]);
  }
  // Supreme's accountability loop, once, so reports, audit findings and briefs exist
  await q(`UPDATE post_mentions SET created_at = now() - interval '30 hours' WHERE entity_id IN (SELECT id FROM entities WHERE handle = 'cityinfra')`);
  await q(`UPDATE post_mentions SET created_at = now() - interval '60 hours' WHERE entity_id IN (SELECT id FROM entities WHERE handle = 'ward12')`);
  const transportId = (await one(`SELECT id FROM entities WHERE handle = 'citybus'`)).id;
  await tx((db) => submitReport(db, { entityId: transportId, days: 7, source: 'ENTITY', narrative: 'Route 17 diversion handled; depot flooding still limits two buses. Next week: permanent drain fix with the city.' }));
  await runAudit();
  await sendAllBriefs({ days: 7 });
  await q(`UPDATE webhook_deliveries SET status = 'DELIVERED' WHERE status = 'PENDING' AND app_id IN (SELECT id FROM agent_apps WHERE name LIKE 'DEMO %')`);

  const credentials = Object.fromEntries(Object.entries(out.creds).map(([k, v]) => [k, { appId: v.app.id, kind: v.app.kind, name: v.app.name, ...v.credentials }]));
  const file = new URL('../.demo-credentials.json', import.meta.url);
  await writeFile(file, JSON.stringify({ note: 'DEMO credentials for local development only. Never commit.', password: DEMO_PASSWORD, users: ['tony', 'anna', 'rahul', 'maya', 'arjun', 'infra_ops', 'route_ops', 'trail_ops'], apps: credentials }, null, 2));
  log(`seeded ${out.n} chatter posts, 5 demo cases, 4 verified accounts (2 government offices, 1 company, 1 ward representative), tags, a survey, a report, audit findings and briefs`);
  log(`demo logins: tony@demo.nexa.local / ${DEMO_PASSWORD}   ·   org panel: infra_ops@demo.nexa.local / ${DEMO_PASSWORD}`);
  log(`agent credentials → backend/.demo-credentials.json`);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
