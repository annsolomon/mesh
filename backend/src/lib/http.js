import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { ApiError } from './errors.js';
import { log } from './log.js';

export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.set('x-request-id', req.id);
  next();
}

/** Consistent envelope: { success, data, requestId, timestamp } */
export function send(res, data, status = 200) {
  res.status(status).json({ success: true, data, requestId: res.req.id, timestamp: new Date().toISOString() });
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(err, req, res, _next) {
  let status = 500, code = 'INTERNAL', message = 'Something went wrong on our side', details;
  if (err instanceof ZodError) {
    status = 422; code = 'VALIDATION'; message = 'Some fields are invalid';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (err instanceof ApiError) {
    ({ status, code, message, details } = err);
  } else if (err?.type === 'entity.too.large') {
    status = 413; code = 'TOO_LARGE'; message = 'Request body is too large';
  } else if (err?.type === 'entity.parse.failed') {
    status = 400; code = 'BAD_JSON'; message = 'Request body is not valid JSON';
  } else if (err?.code === '23505') {
    status = 409; code = 'CONFLICT'; message = 'That already exists';
  } else if (err?.code === '22P02') {
    status = 400; code = 'BAD_REQUEST'; message = 'Malformed identifier';
  } else if (err?.code === 'LIMIT_FILE_SIZE') {
    status = 413; code = 'TOO_LARGE'; message = 'File is too large';
  } else {
    log.error('unhandled_error', { requestId: req.id, path: req.path, message: err?.message, stack: err?.stack });
  }
  res.status(status).json({
    success: false,
    error: { code, message, ...(details ? { details } : {}) },
    requestId: req.id,
    timestamp: new Date().toISOString(),
  });
}

/** Cursor helpers: opaque base64url JSON. */
export const encodeCursor = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function decodeCursor(s) {
  if (!s) return null;
  try { return JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8')); } catch { return null; }
}
