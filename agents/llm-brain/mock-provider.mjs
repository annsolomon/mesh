// A stand-in for model providers, so the LLM wiring can be tested end to end for free.
// Answers deterministically from the data it is sent, in four shapes:
//   POST /v1/chat/completions                  OpenAI-compatible   (Authorization: Bearer mock)
//   POST /v1/messages                          Anthropic           (x-api-key: mock)
//   POST /v1beta/models/<m>:generateContent    Gemini              (x-goog-api-key: mock)
//   POST /generate                             a self-trained model: {"inputs": "...", "system": "..."} → [{"generated_text": "..."}]
// It also returns deliberately invalid proposals, to prove the brain rejects them.
//   node agents/llm-brain/mock-provider.mjs        (port 9199)
import http from 'node:http';

const PORT = Number(process.env.MOCK_LLM_PORT || 9199);
function answer(system, user) {
  if (/^Reply with \{"ok":true/.test(user)) return { ok: true, level: user.match(/"level":"(\w+)"/)[1] };
  if (system.startsWith('You reply for')) {
    const p = JSON.parse(user.slice(user.indexOf('Post: ') + 6));
    return { reply: { text: `Mock model: thanks, we have logged "${p.text.slice(0, 40)}" and will update you here.`, summary: 'Acknowledge the tag', confidence: 'MEDIUM' } };
  }
  if (system.startsWith('You write the weekly progress report')) {
    const m = JSON.parse(user.slice(user.indexOf('Numbers: ') + 9));
    return { narrative: `Mock model: ${m.cases_received} case(s) matched, ${m.cases_answered} answered; ${m.tags_answered} of ${m.tags_received} tags answered.` };
  }
  if (system.startsWith('You are Supreme, NEXA\'s oversight layer, reviewing')) {
    const d = JSON.parse(user);
    return { status: d.rulesReview?.status ?? 'quiet', score: d.rulesReview?.score ?? null, findings: ['Mock model: numbers and narrative agree.'], strengths: [], asks: [] };
  }
  if (system.startsWith('You are the Industry AI')) {
    const d = JSON.parse(user);
    const recommendations = d.unroutedCases.filter((u) => u.candidates.length).slice(0, 4).map((u) => ({
      caseId: u.case.id, kind: 'ROUTE', summary: `Route "${u.case.title}" to ${u.candidates[0].name}`,
      reason: `Mock model: ${u.case.independentReports} voice(s); best candidate by the industry data.`, payload: { entityId: u.candidates[0].entityId }, confidence: 'MEDIUM',
    }));
    if (d.unroutedCases[0]) recommendations.push({ caseId: d.unroutedCases[0].case.id, kind: 'ROUTE', summary: 'Route to an organisation that does not exist', payload: { entityId: '00000000-0000-0000-0000-000000000000' } });
    const analyses = d.recurring.slice(0, 2).map((r) => ({ caseId: r.items[0].id, summary: `Mock model: ${r.cases} cases at ${r.place}; check for a shared cause.`, findings: { algorithm: 'recurring' }, confidence: 'LOW' }));
    return { analyses, recommendations };
  }
  if (system.startsWith('You are Supreme')) {
    const d = JSON.parse(user.slice(user.indexOf('Data: ') + 6));
    const unrouted = d.cases.filter((c) => !c.organisation);
    return {
      answer: `Mock model: ${d.overview?.open_cases ?? d.cases.length} open cases, ${unrouted.length} not routed in the latest ${d.cases.length}. Sweep coverage ${Math.round((d.sweep?.coverage ?? 0) * 100)}%.`,
      sources: [...unrouted.slice(0, 3).map((c) => ({ type: 'case', id: c.id, label: `Case #${c.caseNo}` })), { type: 'case', id: 'invented-id', label: 'should be dropped' }],
      confidence: 'MEDIUM',
    };
  }
  const c = JSON.parse(user.slice(user.indexOf('Case: ') + 6));
  const org = JSON.parse(user.slice(user.indexOf('Organisation: ') + 14, user.indexOf('\nCase: ')));
  return {
    analysis: { summary: `Mock model: ${c.independentVoices} people reported "${c.title}".`, findings: { voices: c.independentVoices }, confidence: 'MEDIUM' },
    recommendations: c.status === 'ROUTED' ? [{
      kind: 'RESPONSE', summary: `Acknowledge "${c.title}"`, reason: 'Nobody has answered yet.',
      payload: { text: `${org.name ?? 'We'} have seen the ${c.independentVoices} reports about "${c.title}" at ${c.place} and will update this case within 24 hours.` }, confidence: 'MEDIUM',
    }, { kind: 'PUBLISH_NOW', summary: 'not an allowed kind' }] : [],
  };
}

const text = (obj) => `Here you go:\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\``;
const send = (res, obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const auth = req.headers.authorization === 'Bearer mock' || req.headers['x-api-key'] === 'mock' || req.headers['x-goog-api-key'] === 'mock' || req.headers['x-model-key'] === 'mock';
    if (!auth) { res.writeHead(401).end('{"error":"bad key"}'); return; }
    try {
      const b = JSON.parse(body);
      if (req.url === '/v1/chat/completions') {
        const out = answer(b.messages.find((m) => m.role === 'system').content, b.messages.find((m) => m.role === 'user').content);
        return send(res, { id: 'mock', object: 'chat.completion', model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: text(out) }, finish_reason: 'stop' }] });
      }
      if (req.url === '/v1/messages') {
        return send(res, { id: 'msg_mock', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: text(answer(b.system, b.messages[0].content)) }] });
      }
      if (/^\/v1beta\/models\/[^/]+:generateContent$/.test(req.url)) {
        return send(res, { candidates: [{ content: { role: 'model', parts: [{ text: text(answer(b.systemInstruction.parts[0].text, b.contents[0].parts[0].text)) }] } }] });
      }
      if (req.url === '/generate') {
        return send(res, [{ generated_text: text(answer(b.system, b.inputs)) }]);
      }
      res.writeHead(404).end('{"error":"unknown path"}');
    } catch (e) {
      res.writeHead(500).end(JSON.stringify({ error: e.message }));
    }
  });
}).listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ agent: 'mock-llm', event: 'listening', port: PORT })));
