// Model providers for the LLM brain — any hosted model, any local model, or your own trained one.
//
// Everything is configured with environment variables. A level can override any of them with its own
// prefix (ORG_, INDUSTRY_, SUPREME_), e.g. ORG_LLM_PROVIDER=custom to give only the organisation agent
// your own model while the other levels use a hosted one.
//
//   LLM_PROVIDER      openai | anthropic | gemini | azure | custom   (or a preset name, see PRESETS)
//   LLM_API_KEY       the key for that provider (provider-specific names like OPENAI_API_KEY also work)
//   LLM_MODEL         model / deployment name
//   LLM_BASE_URL      API base (presets fill this in)
//   LLM_JSON_MODE=1   ask OpenAI-compatible servers for strict JSON (if your server supports it)
//
// Your own trained model (LLM_PROVIDER=custom):
//   LLM_URL                 full endpoint, e.g. https://my-model.example.com/generate
//   LLM_AUTH_HEADER         header that carries the key (default Authorization; empty = no auth)
//   LLM_AUTH_PREFIX         text before the key (default "Bearer "; set to "" for raw keys)
//   LLM_HEADERS             extra headers as JSON, e.g. {"X-Tenant":"nexa"}
//   LLM_REQUEST_TEMPLATE    request body as JSON with placeholders (or LLM_REQUEST_TEMPLATE_FILE):
//                             "{{system}}" "{{prompt}}" "{{input}}" (system + prompt in one string)
//                             "{{messages}}" (chat array) "{{model}}" "{{max_tokens}}" "{{temperature}}"
//                           A placeholder must be a whole JSON string value; numbers and arrays are
//                           inserted with their real type. Default: {"model","system","prompt","max_tokens"}.
//   LLM_RESPONSE_PATH       where the text is in the reply, e.g. "generated_text", "0.generated_text",
//                           "choices.0.message.content", "output.text". Left empty, common shapes are tried.
import { readFileSync } from 'node:fs';

export const PRESETS = {
  // OpenAI-compatible hosted APIs
  openai: { kind: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keys: ['OPENAI_API_KEY'] },
  groq: { kind: 'openai', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keys: ['GROQ_API_KEY'] },
  openrouter: { kind: 'openai', base: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct', keys: ['OPENROUTER_API_KEY'] },
  together: { kind: 'openai', base: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', keys: ['TOGETHER_API_KEY'] },
  fireworks: { kind: 'openai', base: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/llama-v3p3-70b-instruct', keys: ['FIREWORKS_API_KEY'] },
  mistral: { kind: 'openai', base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', keys: ['MISTRAL_API_KEY'] },
  deepseek: { kind: 'openai', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keys: ['DEEPSEEK_API_KEY'] },
  xai: { kind: 'openai', base: 'https://api.x.ai/v1', model: 'grok-3-mini', keys: ['XAI_API_KEY'] },
  perplexity: { kind: 'openai', base: 'https://api.perplexity.ai', model: 'sonar', keys: ['PERPLEXITY_API_KEY'] },
  huggingface: { kind: 'openai', base: 'https://router.huggingface.co/v1', model: 'meta-llama/Llama-3.1-8B-Instruct', keys: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'] },
  // self-hosted, OpenAI-compatible (no key needed unless you set one)
  ollama: { kind: 'openai', base: 'http://localhost:11434/v1', model: 'llama3.1', keys: [], keyOptional: true },
  lmstudio: { kind: 'openai', base: 'http://localhost:1234/v1', model: 'local-model', keys: [], keyOptional: true },
  vllm: { kind: 'openai', base: 'http://localhost:8000/v1', model: 'my-model', keys: [], keyOptional: true },
  llamacpp: { kind: 'openai', base: 'http://localhost:8080/v1', model: 'local', keys: [], keyOptional: true },
  tgi: { kind: 'openai', base: 'http://localhost:8080/v1', model: 'tgi', keys: ['HF_TOKEN'], keyOptional: true },
  // native APIs
  anthropic: { kind: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-sonnet-5', keys: ['ANTHROPIC_API_KEY'] },
  gemini: { kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash', keys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
  azure: { kind: 'azure', base: '', model: '', keys: ['AZURE_OPENAI_API_KEY'] },
  // your own model, any request/response shape
  custom: { kind: 'custom', base: '', model: '', keys: ['CUSTOM_LLM_API_KEY'], keyOptional: true },
};

/** Reads one level's model configuration. `level` is 'org' | 'industry' | 'supreme'. */
export function configFor(level, env = process.env) {
  const prefix = `${level.toUpperCase()}_`;
  // blank values count as "not set", except where blank is meaningful (an empty auth prefix)
  const get = (name, { blankIsValue = false } = {}) => {
    const own = env[`${prefix}${name}`];
    if (own !== undefined && (own !== '' || blankIsValue)) return own;
    const shared = env[name];
    return shared !== undefined && (shared !== '' || blankIsValue) ? shared : undefined;
  };
  let provider = (get('LLM_PROVIDER') || '').toLowerCase();
  if (!provider) {
    // nothing chosen: infer from what is configured, never assume a vendor
    if (get('LLM_URL')) provider = 'custom';
    else {
      const found = Object.entries(PRESETS).find(([, p]) => p.keys.some((k) => env[k]));
      provider = found?.[0] ?? '';
    }
  }
  if (!provider) return { level, provider: null, ready: false, problem: 'no model configured (set LLM_PROVIDER)' };
  const preset = PRESETS[provider];
  if (!preset) return { level, provider, ready: false, problem: `unknown LLM_PROVIDER "${provider}" — one of ${Object.keys(PRESETS).join(', ')}` };

  const key = get('LLM_API_KEY') || preset.keys.map((k) => env[k]).find(Boolean) || '';
  const cfg = {
    level, provider, kind: preset.kind, key,
    model: get('LLM_MODEL') || preset.model,
    base: (get('LLM_BASE_URL') || preset.base || '').replace(/\/$/, ''),
    url: get('LLM_URL') || '',
    jsonMode: get('LLM_JSON_MODE') === '1',
    temperature: Number(get('LLM_TEMPERATURE') ?? 0.2),
    timeoutMs: Number(get('LLM_TIMEOUT_MS') || 45000),
    azureApiVersion: get('AZURE_OPENAI_API_VERSION') || '2024-10-21',
    authHeader: get('LLM_AUTH_HEADER', { blankIsValue: true }) ?? 'Authorization',
    authPrefix: get('LLM_AUTH_PREFIX', { blankIsValue: true }) ?? 'Bearer ',
    headers: parseJsonEnv(get('LLM_HEADERS'), 'LLM_HEADERS') ?? {},
    template: loadTemplate(get('LLM_REQUEST_TEMPLATE'), get('LLM_REQUEST_TEMPLATE_FILE')),
    responsePath: get('LLM_RESPONSE_PATH') || '',
  };
  const problems = [];
  if (!cfg.key && !preset.keyOptional) problems.push(`no API key (LLM_API_KEY or ${preset.keys.join(' / ')})`);
  if (preset.kind === 'custom' && !cfg.url) problems.push('LLM_URL is required for a custom model');
  if (preset.kind === 'azure' && (!cfg.base || !cfg.model)) problems.push('azure needs LLM_BASE_URL (https://<resource>.openai.azure.com) and LLM_MODEL (the deployment name)');
  if (!cfg.model && preset.kind !== 'custom') problems.push('LLM_MODEL is required');
  return { ...cfg, ready: problems.length === 0, problem: problems.join('; ') || null };
}

function parseJsonEnv(value, name) {
  if (!value) return null;
  try { return JSON.parse(value); } catch { throw new Error(`${name} is not valid JSON`); }
}

const DEFAULT_TEMPLATE = { model: '{{model}}', system: '{{system}}', prompt: '{{prompt}}', max_tokens: '{{max_tokens}}' };
function loadTemplate(inline, file) {
  if (file) return parseJsonEnv(readFileSync(file, 'utf8'), 'LLM_REQUEST_TEMPLATE_FILE');
  return parseJsonEnv(inline, 'LLM_REQUEST_TEMPLATE') ?? DEFAULT_TEMPLATE;
}

/** Replaces whole-string placeholders with typed values. Never builds JSON by string concatenation. */
export function fillTemplate(node, vars) {
  if (typeof node === 'string') {
    const whole = node.match(/^\{\{(\w+)\}\}$/);
    if (whole && Object.hasOwn(vars, whole[1])) return vars[whole[1]];
    return node.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) && typeof vars[k] !== 'object' ? String(vars[k]) : m));
  }
  if (Array.isArray(node)) return node.map((x) => fillTemplate(x, vars));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fillTemplate(v, vars)]));
  return node;
}

/** Reads "a.b.0.c" from an object. */
export function pick(obj, path) {
  return path.split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[/^\d+$/.test(k) ? Number(k) : k]), obj);
}

// shapes a self-hosted server commonly replies with, tried in order when LLM_RESPONSE_PATH is empty
const COMMON_PATHS = ['choices.0.message.content', 'choices.0.text', 'content.0.text', 'candidates.0.content.parts.0.text',
  'message.content', 'generated_text', '0.generated_text', 'output.text', 'output', 'response', 'text', 'completion', 'result', 'answer', 'data'];

export function extractText(json, path = '') {
  if (typeof json === 'string') return json;
  if (path) {
    const v = pick(json, path);
    if (typeof v !== 'string') throw new Error(`LLM_RESPONSE_PATH "${path}" did not point at text`);
    return v;
  }
  for (const p of COMMON_PATHS) {
    const v = pick(json, p);
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join('');
  }
  // the model may already reply with the JSON object the brain wants
  if (json && typeof json === 'object') return JSON.stringify(json);
  throw new Error('could not find the text in the model reply — set LLM_RESPONSE_PATH');
}

/** Builds the HTTP request for one call. Exported for tests. */
export function buildRequest(cfg, { system, user, maxTokens }) {
  const authHeaders = (header, prefix) => (cfg.key && header ? { [header]: `${prefix}${cfg.key}` } : {});
  switch (cfg.kind) {
    case 'anthropic':
      return {
        url: `${cfg.base}/v1/messages`,
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01', ...cfg.headers },
        body: { model: cfg.model, max_tokens: maxTokens, temperature: cfg.temperature, system, messages: [{ role: 'user', content: user }] },
        text: (j) => (j.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
      };
    case 'gemini':
      return {
        url: `${cfg.base}/models/${encodeURIComponent(cfg.model)}:generateContent`,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.key, ...cfg.headers },
        body: {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: cfg.temperature, ...(cfg.jsonMode ? { responseMimeType: 'application/json' } : {}) },
        },
        text: (j) => (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
      };
    case 'azure':
      return {
        url: `${cfg.base}/openai/deployments/${encodeURIComponent(cfg.model)}/chat/completions?api-version=${cfg.azureApiVersion}`,
        headers: { 'content-type': 'application/json', 'api-key': cfg.key, ...cfg.headers },
        body: { max_tokens: maxTokens, temperature: cfg.temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(cfg.jsonMode ? { response_format: { type: 'json_object' } } : {}) },
        text: (j) => j.choices?.[0]?.message?.content ?? '',
      };
    case 'custom': {
      const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
      return {
        url: cfg.url,
        headers: { 'content-type': 'application/json', ...authHeaders(cfg.authHeader, cfg.authPrefix), ...cfg.headers },
        body: fillTemplate(cfg.template, {
          system, prompt: user, input: `${system}\n\n${user}`, messages, model: cfg.model,
          max_tokens: maxTokens, temperature: cfg.temperature,
        }),
        text: (j) => extractText(j, cfg.responsePath),
      };
    }
    default: // openai-compatible
      return {
        url: `${cfg.base}/chat/completions`,
        headers: { 'content-type': 'application/json', ...authHeaders('authorization', 'Bearer '), ...cfg.headers },
        body: {
          model: cfg.model, max_tokens: maxTokens, temperature: cfg.temperature,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          ...(cfg.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        },
        text: (j) => {
          const c = j.choices?.[0]?.message?.content;
          return Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : c ?? j.choices?.[0]?.text ?? '';
        },
      };
  }
}

/** One model call → the reply text. Keys never appear in errors. */
export async function callModel(cfg, { system, user, maxTokens = 1200 }, fetchImpl = fetch) {
  if (!cfg.ready) throw new Error(cfg.problem ?? 'model not configured');
  const req = buildRequest(cfg, { system, user, maxTokens });
  const res = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: AbortSignal.timeout(cfg.timeoutMs) });
  const raw = await res.text();
  const scrub = (s) => (cfg.key ? s.split(cfg.key).join('***') : s);
  if (!res.ok) throw new Error(`${cfg.provider} HTTP ${res.status}: ${scrub(raw.slice(0, 200))}`);
  let json;
  try { json = JSON.parse(raw); } catch { return raw; }   // plain-text servers
  return req.text(json);
}

/** Pulls the first JSON object out of model text (handles ``` fences and chatter around it). */
export function parseJsonReply(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error('model did not return JSON');
  // walk to the matching brace so trailing text doesn't break parsing
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
  }
  throw new Error('model returned incomplete JSON');
}

/** What /health shows — never the key. */
export const describe = (cfg) => ({
  provider: cfg.provider, kind: cfg.kind ?? null, model: cfg.model || null, endpoint: cfg.kind === 'custom' ? cfg.url : cfg.base || null,
  keySet: Boolean(cfg.key), ready: cfg.ready, problem: cfg.problem,
});
