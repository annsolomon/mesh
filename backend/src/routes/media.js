import { Router } from 'express';
import multer from 'multer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { send, wrap } from '../lib/http.js';
import { requireUser } from '../auth/middleware.js';
import { rateLimit } from '../lib/ratelimit.js';
import { badRequest } from '../lib/errors.js';

// Object-storage seam: local disk today (docker volume), S3/R2 later behind the same route.
mkdirSync(config.uploadDir, { recursive: true });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

const sniff = (b) => {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
};

/** Removes APP1 (EXIF/XMP, incl. GPS) segments from a JPEG without re-encoding. */
export function stripJpegMetadata(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const parts = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1];
    if (marker === 0xda) break;                       // start of scan: rest is image data
    const len = buf.readUInt16BE(i + 2);
    if (marker !== 0xe1) parts.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  parts.push(buf.subarray(i));
  return Buffer.concat(parts);
}

export const mediaRouter = Router();
mediaRouter.post('/', requireUser, rateLimit({ name: 'upload', limit: 30, windowSec: 3600 }), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw badRequest('Attach an image in the "file" field');
  const ext = sniff(req.file.buffer);   // trust bytes, not the client's mime type
  if (!ext) throw badRequest('Only JPEG, PNG or WebP images are supported');
  const name = `${randomUUID()}.${ext}`;
  writeFileSync(config.uploadDir + name, ext === 'jpg' ? stripJpegMetadata(req.file.buffer) : req.file.buffer);
  send(res, { url: `${config.publicBaseUrl}/media/${name}`, path: `/media/${name}`, bytes: req.file.size }, 201);
}));
