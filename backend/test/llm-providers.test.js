// The LLM brain's provider layer (agents/llm-brain/providers.mjs): every request shape and reply shape.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, callModel, configFor, extractText, fillTemplate, parseJsonReply, PRESETS } from '../../agents/llm-brain/providers.mjs';

const call = { system: 'SYS', user: 'USER', maxTokens: 77 };

describe('LLM providers', () => {
  test('nothing configured means no model, and no vendor is assumed', () => {
    const c = configFor('org', {});
    assert.equal(c.ready, false);
    assert.equal(c.provider, null);
    assert.match(configFor('org', { LLM_PROVIDER: 'nope' }).problem, /unknown LLM_PROVIDER/);
  });

  test('provider is inferred from whichever key is present', () => {
    assert.equal(configFor('org', { GROQ_API_KEY: 'k' }).provider, 'groq');
    assert.equal(configFor('org', { LLM_URL: 'http://x/gen' }).provider, 'custom');
  });

  test('presets fill base URL and model; keys are required only for hosted APIs', () => {
    const ollama = configFor('org', { LLM_PROVIDER: 'ollama' });
    assert.equal(ollama.ready, true);
    assert.equal(ollama.base, 'http://localhost:11434/v1');
    const openai = configFor('org', { LLM_PROVIDER: 'openai' });
    assert.equal(openai.ready, false);
    assert.match(openai.problem, /no API key/);
    assert.equal(configFor('org', { LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' }).ready, true);
    for (const [name, p] of Object.entries(PRESETS)) assert.ok(['openai', 'anthropic', 'gemini', 'azure', 'custom'].includes(p.kind), name);
  });

  test('each level can use its own model', () => {
    const env = { LLM_PROVIDER: 'openai', LLM_API_KEY: 'shared', ORG_LLM_PROVIDER: 'custom', ORG_LLM_URL: 'http://mine/gen', ORG_LLM_API_KEY: 'mine', ORG_LLM_AUTH_PREFIX: '' };
    const org = configFor('org', env);
    const sup = configFor('supreme', env);
    assert.equal(org.provider, 'custom');
    assert.equal(org.key, 'mine');
    assert.equal(org.authPrefix, '', 'a blank prefix is honoured');
    assert.equal(sup.provider, 'openai');
    assert.equal(sup.key, 'shared');
  });

  test('request shapes', () => {
    const oa = buildRequest(configFor('x', { LLM_PROVIDER: 'groq', LLM_API_KEY: 'k', LLM_JSON_MODE: '1' }), call);
    assert.equal(oa.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(oa.headers.authorization, 'Bearer k');
    assert.deepEqual(oa.body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'USER' }]);
    assert.deepEqual(oa.body.response_format, { type: 'json_object' });

    const an = buildRequest(configFor('x', { LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'k' }), call);
    assert.equal(an.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(an.headers['x-api-key'], 'k');
    assert.equal(an.body.system, 'SYS');
    assert.equal(an.body.max_tokens, 77);

    const ge = buildRequest(configFor('x', { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'k', LLM_MODEL: 'g-1' }), call);
    assert.equal(ge.url, 'https://generativelanguage.googleapis.com/v1beta/models/g-1:generateContent');
    assert.equal(ge.headers['x-goog-api-key'], 'k');
    assert.equal(ge.body.systemInstruction.parts[0].text, 'SYS');

    const az = configFor('x', { LLM_PROVIDER: 'azure', LLM_API_KEY: 'k' });
    assert.equal(az.ready, false);
    const az2 = buildRequest(configFor('x', { LLM_PROVIDER: 'azure', LLM_API_KEY: 'k', LLM_BASE_URL: 'https://r.openai.azure.com', LLM_MODEL: 'dep' }), call);
    assert.match(az2.url, /^https:\/\/r\.openai\.azure\.com\/openai\/deployments\/dep\/chat\/completions\?api-version=/);
    assert.equal(az2.headers['api-key'], 'k');
  });

  test('own model: typed placeholders, custom auth header, response path', async () => {
    const cfg = configFor('org', {
      LLM_PROVIDER: 'custom', LLM_URL: 'http://mine/gen', LLM_API_KEY: 'secret', LLM_AUTH_HEADER: 'X-Key', LLM_AUTH_PREFIX: '',
      LLM_HEADERS: '{"X-Tenant":"nexa"}', LLM_MODEL: 'nexa-ft-1',
      LLM_REQUEST_TEMPLATE: '{"inputs":"{{input}}","chat":"{{messages}}","parameters":{"max_new_tokens":"{{max_tokens}}","note":"model {{model}}"}}',
      LLM_RESPONSE_PATH: '0.generated_text',
    });
    const req = buildRequest(cfg, call);
    assert.equal(req.headers['X-Key'], 'secret');
    assert.equal(req.headers['X-Tenant'], 'nexa');
    assert.equal(req.body.inputs, 'SYS\n\nUSER');
    assert.equal(req.body.parameters.max_new_tokens, 77, 'numbers stay numbers');
    assert.equal(req.body.parameters.note, 'model nexa-ft-1');
    assert.equal(req.body.chat[1].content, 'USER');
    // a prompt full of JSON-breaking characters stays a string
    const tricky = buildRequest(cfg, { ...call, user: '"},{"evil":true' });
    assert.equal(tricky.body.inputs, 'SYS\n\n"},{"evil":true');

    const seen = [];
    const fake = async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify([{ generated_text: 'sure: {"ok":true}' }]), { status: 200 });
    };
    assert.deepEqual(parseJsonReply(await callModel(cfg, call, fake)), { ok: true });
    assert.equal(seen[0].url, 'http://mine/gen');

    const failing = async () => new Response('bad key secret', { status: 401 });
    await assert.rejects(callModel(cfg, call, failing), (e) => !e.message.includes('secret') && /HTTP 401/.test(e.message));
  });

  test('reply text is found in common shapes when no path is given', () => {
    assert.equal(extractText({ choices: [{ message: { content: 'a' } }] }), 'a');
    assert.equal(extractText([{ generated_text: 'b' }]), 'b');
    assert.equal(extractText({ response: 'c' }), 'c');
    assert.equal(extractText({ output: { text: 'd' } }), 'd');
    assert.equal(extractText('plain'), 'plain');
    assert.equal(extractText({ answer: 'x', sources: [] }), 'x');
    assert.equal(extractText({ ok: true }), '{"ok":true}', 'a model that already returns the object');
    assert.throws(() => extractText({ a: 1 }, 'b.c'), /did not point at text/);
  });

  test('JSON is pulled out of chatty replies', () => {
    assert.deepEqual(parseJsonReply('Sure!\n```json\n{"a":{"b":"}"}}\n```\nAnything else?'), { a: { b: '}' } });
    assert.throws(() => parseJsonReply('no json here'), /did not return JSON/);
    assert.throws(() => parseJsonReply('{"a":'), /incomplete/);
    assert.deepEqual(fillTemplate({ n: '{{x}}', s: 'v={{x}}' }, { x: 3 }), { n: 3, s: 'v=3' });
  });
});
