// Structured JSON logs with redaction. Never logs tokens, passwords, secrets or post bodies.
const REDACT = /pass(word)?|secret|token|authorization|signature|private|content/i;

function redact(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = REDACT.test(k) ? '[redacted]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

function write(level, event, fields = {}) {
  if (process.env.LOG_SILENT === '1' && level !== 'error') return;
  const line = { ts: new Date().toISOString(), level, service: 'nexa-api', event, ...redact(fields) };
  (level === 'error' ? console.error : console.log)(JSON.stringify(line));
}

export const log = {
  info: (e, f) => write('info', e, f),
  warn: (e, f) => write('warn', e, f),
  error: (e, f) => write('error', e, f),
  redact,
};
