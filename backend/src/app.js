import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { config } from './config.js';
import { errorHandler, requestId } from './lib/http.js';
import { notFound } from './lib/errors.js';
import { optionalUser } from './auth/middleware.js';
import { authRouter, devicesRouter } from './routes/auth.js';
import { socialRouter } from './routes/social.js';
import { civicRouter } from './routes/civic.js';
import { syncRouter } from './routes/sync.js';
import { mediaRouter } from './routes/media.js';
import { verifiedRouter } from './routes/verified.js';
import { adminRouter } from './routes/admin.js';
import { graphRouter, oauthRouter } from './routes/graph.js';
import { systemRouter } from './routes/system.js';
import { simRouter } from './routes/sim.js';
import { fileURLToPath } from 'node:url';

const consoleDir = fileURLToPath(new URL('../../console/public/', import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestId);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.corsOrigins.includes('*') ? true : config.corsOrigins }));
  app.use(express.json({ limit: '512kb' }));

  app.use(systemRouter);
  // Admin + verified-organisation web console (static, same origin as the API).
  // The Industry portal (for accounts) is the same app on its own port, landing on /industry/.
  const csp = helmet.contentSecurityPolicy({
    directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], fontSrc: ["'self'"], connectSrc: ["'self'", 'ws:', 'wss:'], frameAncestors: ["'none'"], upgradeInsecureRequests: null },
  });
  app.get('/', (req, res) => res.redirect(config.portalPort && req.socket.localPort === config.portalPort ? '/industry/' : '/console/'));
  app.use('/console', csp, express.static(consoleDir, { maxAge: '5m', index: 'index.html' }));
  app.use('/industry', csp, express.static(consoleDir, { maxAge: '5m', index: 'industry.html' }));
  app.use('/media', express.static(config.uploadDir, { maxAge: '7d', fallthrough: false }));
  app.use('/oauth', oauthRouter);
  app.use('/graph/v1', graphRouter);

  const v1 = express.Router();
  v1.use(optionalUser);
  v1.use('/auth', authRouter);
  v1.use('/devices', devicesRouter);
  v1.use('/sync', syncRouter);
  v1.use('/media', mediaRouter);
  v1.use('/verified', verifiedRouter);
  v1.use('/admin/sim', simRouter);
  v1.use('/admin', adminRouter);
  v1.use(socialRouter);
  v1.use(civicRouter);
  app.use('/api/v1', v1);

  app.use((req, _res, next) => next(notFound(`No route for ${req.method} ${req.path}`)));
  app.use(errorHandler);
  return app;
}
