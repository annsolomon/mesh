// Simulator (admin only; disabled in production unless SIMULATOR=1).
import { Router } from 'express';
import { z } from 'zod';
import { send, wrap } from '../lib/http.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { requireAdmin, requireUser } from '../auth/middleware.js';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { catalog, runScenario } from '../sim/scenario.js';
import { clearSimulation, createLoadRun, getRun, listRuns, runLoad } from '../sim/load.js';
import { SCALES } from '../sim/catalog.js';
import { SPEEDS, isLiveRunning, startLive, state as liveState, stopLive } from '../sim/live.js';
import { log } from '../lib/log.js';

export const simRouter = Router();
simRouter.use(requireUser, requireAdmin, (_req, _res, next) => (config.simulator ? next() : next(forbidden('The simulator is turned off on this server (SIMULATOR=1 turns it on).'))));

simRouter.get('/catalog', wrap(async (_req, res) => {
  send(res, { ...catalog(), scales: Object.fromEntries(Object.entries(SCALES).map(([k, v]) => [k, v])) });
}));

simRouter.post('/scenario', wrap(async (req, res) => {
  const b = z.object({
    templateId: z.string().max(40).optional(), text: z.string().max(500).optional(), title: z.string().max(120).optional(),
    industry: z.string().optional(), place: z.string().max(80).optional(), severity: z.enum(['LOW', 'MODERATE', 'HIGH', 'CRITICAL']).optional(),
    reporters: z.number().int().min(1).max(500).optional(), repeats: z.number().int().min(0).max(500).optional(),
    bystanders: z.number().int().min(0).max(500).optional(), likes: z.number().int().min(0).max(5000).optional(),
    spreadMinutes: z.number().int().min(1).max(1440).optional(), outcome: z.enum(['fixed', 'partly', 'not_fixed', 'open']).optional(),
    autoApprove: z.boolean().optional(), ensureOrganisation: z.boolean().optional(), joinExisting: z.boolean().optional(),
    assignTo: z.string().uuid().optional(), handOff: z.boolean().optional(), seed: z.number().int().optional(),
  }).parse(req.body ?? {});
  if (!b.templateId && !b.text) throw unprocessable('Pick a problem or describe one');
  try {
    const out = await runScenario(b, { id: req.user.id });
    await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SIMULATION_SCENARIO', target: out.runId, meta: { caseNo: out.stats.case.caseNo }, requestId: req.id });
    send(res, out, 201);
  } catch (e) {
    if (e.status) throw e;
    throw unprocessable(e.message);
  }
}));

let loading = null;
// the in-memory flag clears a moment after the run row says DONE; trust the row
async function loadRunning() {
  if (!loading) return false;
  const r = await getRun(loading);
  if (r?.status !== 'RUNNING') loading = null;
  return Boolean(loading);
}
simRouter.post('/load', wrap(async (req, res) => {
  const b = z.object({ scale: z.enum(Object.keys(SCALES)).default('small'), days: z.number().int().min(3).max(30).default(30), seed: z.number().int().optional() }).parse(req.body ?? {});
  if (await loadRunning()) throw conflict('A full-scale simulation is already running', { runId: loading });
  const run = await createLoadRun(b, { id: req.user.id });
  loading = run.id;
  runLoad(b, { id: req.user.id }, { run })
    .then(() => log.info('sim_load_done', { runId: run.id }))
    .catch((e) => log.error('sim_load_failed', { runId: run.id, message: e.message }))
    .finally(() => { loading = null; });
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SIMULATION_LOAD', target: run.id, meta: b, requestId: req.id });
  send(res, { runId: run.id, ...b }, 202);
}));

simRouter.get('/runs', wrap(async (_req, res) => send(res, { items: await listRuns(), loading })));
simRouter.get('/runs/:id', wrap(async (req, res) => {
  const r = await getRun(req.params.id);
  if (!r) throw notFound('Simulation not found');
  send(res, r);
}));

// ── live: a simulated city that keeps running ─────────────────────────
simRouter.get('/live', wrap(async (_req, res) => send(res, { ...liveState(), speeds: SPEEDS })));

simRouter.post('/live/start', wrap(async (req, res) => {
  const b = z.object({ speed: z.enum(Object.keys(SPEEDS)).default('normal') }).parse(req.body ?? {});
  if (await loadRunning()) throw conflict('Wait for the full-scale simulation to finish');
  const s = await startLive(b, { id: req.user.id });
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SIMULATION_LIVE_STARTED', target: s.runId, meta: b, requestId: req.id });
  send(res, s, 201);
}));

simRouter.post('/live/stop', wrap(async (req, res) => {
  const s = await stopLive();
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SIMULATION_LIVE_STOPPED', target: s.lastRun ?? null, requestId: req.id });
  send(res, s);
}));

simRouter.delete('/', wrap(async (req, res) => {
  if ((await loadRunning()) || isLiveRunning()) throw conflict('Stop the running simulation first');
  const out = await clearSimulation();
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SIMULATION_CLEARED', meta: out, requestId: req.id });
  send(res, out);
}));
