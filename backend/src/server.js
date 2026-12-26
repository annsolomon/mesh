import http from 'node:http';
import bcrypt from 'bcryptjs';
import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { one, pool, q } from './db/pool.js';
import { attachSockets } from './realtime/sockets.js';
import { startWebhookWorker } from './realtime/webhooks.js';
import { scheduleAccountability } from './services/accountability.js';
import { closeRedis, getRedis } from './lib/redis.js';
import { log } from './lib/log.js';

async function bootstrapAdmin() {
  const exists = await one(`SELECT 1 FROM users WHERE role = 'ADMIN'`);
  if (exists || !config.bootstrapAdminPassword) return;
  await q(`INSERT INTO users (handle, display_name, email, password_hash, role) VALUES ('nexa_admin','NEXA Admin',$1,$2,'ADMIN')
    ON CONFLICT DO NOTHING`, [config.bootstrapAdminEmail, await bcrypt.hash(config.bootstrapAdminPassword, 11)]);
  log.info('bootstrap_admin_created', { email: config.bootstrapAdminEmail });
}

async function main() {
  await migrate({ log: (m) => log.info('migration', { m }) });
  await bootstrapAdmin();
  getRedis();
  const server = http.createServer(createApp());
  const closeSockets = attachSockets(server);
  const stopWebhooks = config.disableWorkers ? () => {} : startWebhookWorker();
  const stopAccountability = config.disableWorkers ? () => {} : await scheduleAccountability({ auditMinutes: config.auditIntervalMinutes, briefHours: config.briefIntervalHours });
  const stopWorker = () => { stopWebhooks(); stopAccountability(); import('./sim/live.js').then((m) => m.stopLive('stopped with the server')).catch(() => {}); };
  server.listen(config.port, () => log.info('listening', { port: config.port, env: config.env }));
  // the Industry portal: same app, its own port, lands on /industry/
  let portal = null;
  let closePortalSockets = () => {};
  if (config.portalPort && config.portalPort !== config.port) {
    portal = http.createServer(createApp());
    closePortalSockets = attachSockets(portal);
    portal.on('error', (e) => log.warn('portal_not_started', { port: config.portalPort, message: e.message }));
    portal.listen(config.portalPort, () => log.info('portal_listening', { port: config.portalPort }));
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutdown', { signal });
    stopWorker();
    closeSockets();
    closePortalSockets();
    portal?.close();
    server.close(async () => {          // stop accepting, let in-flight requests finish
      await closeRedis();
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => { log.error('fatal', { message: e.message, stack: e.stack }); process.exit(1); });
