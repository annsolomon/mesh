# NEXA Agent Connect — plugging in your AI

NEXA exposes an **Instagram-Graph-style API** so external agentic AI can plug in without touching
the platform code.

| AI | App kind (code) | Created by | Sees | Can propose |
|---|---|---|---|---|
| **Supreme** | `SUPREME` (`nxs_…`) | an admin → *AI apps* | **every bit**: walks every resource through `/sweep` (posts, signals, cases, internal timeline, recommendations, feedback, accounts, profiles, surveys, tags, progress reports, briefs, audit findings, AI apps, audit log, webhook health); every sector's algorithms; the accountability board | everything incl. `ROUTE`, `REOPEN`; reviews reports; sends briefs; runs the audit; answers **Ask Supreme** |
| **Industry AI** (one per account) | `AGENT` (`nxc_…`) | a verified account — company, NGO, government office or public representative → *Industry AI* | its cases, posts that tag it, posts in its field and area (`/feed`), its surveys and results, its reports, briefs and audit findings, its own field's trends | `RESPONSE`, `ACTION`, `STATUS_CHANGE`, `NOTE`, **`REPLY`**, **`SURVEY`**; sends progress reports |
| **Sector desk** (optional) | `INDUSTRY` (`nxi_…`) | an admin → *AI apps*, bound to one sector | every case and signal in that sector across all accounts, related posts, the sector algorithms | `NOTE`, `ROUTE` (inside the sector) |

`GET /graph/v1/me` returns the app's `level` (kind, number, industry, what it sees, what it can propose).

Three rules hold at every level, and the server enforces them:

1. **AI recommends, a human approves, then the system executes.** Nothing an app posts is public or
   executed until a person approves it in the console (and can edit the text first). The one exception is an
   account that turns on *autopublish*: its Industry AI's replies and case responses go out at once, labelled
   "written by its Industry AI", and Supreme audits every one.
2. **No reporter identities or private data, ever.** Payloads are allow-listed; AI sees what was reported, not who
   reported it. Emails, passwords, tokens, secrets, device ids/keys, bookmarks, blocks and notifications never
   leave the server, at any level (the sweep manifest lists exactly what is excluded).
3. **AI analysis is labelled.** `POST /analysis` lands on the case timeline as *internal* and marked
   "AI · not a verified fact".

## Layout

```
agents/
├── sdk/nexa-client.mjs        zero-dependency client (token, Graph calls, webhook signature check)
├── reference-agent/           a working account Industry AI (cases, tags, reports, briefs)
│   ├── agent.mjs
│   └── brain.mjs              ← replace, or point AGENT_BRAIN_URL at your model
├── supreme-adapter/           L1: sweeps every bit, answers Ask Supreme, routes where no Industry AI is listening
│   └── server.mjs             ← point SUPREME_BRAIN_URL at your model
├── industry-adapter/          sector desk: scans one sector, runs the algorithms, notes patterns, proposes routes
│   └── server.mjs             ← point INDUSTRY_BRAIN_URL at your model
├── llm-brain/                 a language-model brain for all three levels (your provider key)
├── org-agent/                 ← drop the organisation-AI ZIP here
├── industry/                  ← drop the industry-AI ZIP here
├── supreme/                   ← drop the Supreme-AI ZIP here
├── demo/setup.mjs             creates one app per level and writes their .env files (local demo)
├── demo/loop.mjs              drives the full loop end-to-end
└── run-all.mjs                runs all three together
```

## Try it (5 minutes, local or Codespaces)

```bash
cd backend
npm run seed -- --reset          # demo data: users, organisations, cases
npm start                        # terminal 1 — API + console on :8080
npm run agents:setup             # terminal 2 — creates a Supreme app, an Infrastructure Industry app and an org agent, writes agents/*/.env
npm run agents                   #            — starts all three (:8788 Supreme, :8789 Industry, :8787 org agent)
npm run demo:loop                # terminal 3 — runs the loop below
```

Expected output (verified against a live server):

```
1  citizen reported → case #11 (DETECTED)
2  INDUSTRY AI (Industry adapter · infrastructure …) proposed: Route "Footbridge planks broken" to DEMO Infrastructure Response Org
   why: 1 independent voice(s), severity HIGH. Best match in Infrastructure: 9/10 capacity free; responded to 100% of its cases.
3  admin approved → ROUTED
4  org agent drafted: "DEMO Infrastructure Response Org is aware that 1 person reported …"
   public timeline still: CREATED → ROUTED  (nothing published yet)
5  org approved → ACKNOWLEDGED: "… — Infra Desk"
6  citizen notified: OFFICIAL_RESPONSE, CASE_UPDATE
7  Ask Supreme (external:Supreme adapter …): 1 open case(s) are not routed: #8 Possible flooding at Lower Crossing (6 voices).
8  Ask Supreme: Every resource has been swept at least once — coverage …%. posts … (1 pass), …
9  Infrastructure: trend emerging · gap 0 (well covered) · 0 recurring place(s) · 0 similar pair(s) · 1 cross-industry hotspot(s)
```

Supreme leaves step 2 to the Industry AI because one is listening for infrastructure
(`SUPREME_DEFER_TO_INDUSTRY=0` turns that off).

Then open the console (`/console/`) as `admin@nexa.local` / `nexa-admin-123` or `infra_ops` / `nexa-demo-123`
to see the same recommendations, decisions and audit trail.

## Plugging in the organisation AI (the `org-agent` ZIP)

Pick whichever fits the ZIP:

**A. It's an HTTP service (any language).** Run it, then set in `reference-agent/.env`:

```
AGENT_BRAIN_URL=http://localhost:9000/think
AGENT_MODEL_NAME=your-model-name
```

The reference agent handles tokens, webhooks, signatures, de-duplication and retries, and calls your
service with:

```json
POST /think
{ "case": { "id", "caseNo", "title", "category", "severity", "status", "place", "independentReports",
            "timeline": [...], "reports": [{ "title", "summary", "severity", "place", "content", "created_at" }],
            "feedback": { "yes", "partial", "no" } },
  "organisation": { "id", "name", "industry", "service_area" },
  "event": "case.routed" }
```

It must reply:

```json
{ "analysis": { "summary": "…", "findings": {}, "confidence": "LOW|MEDIUM|HIGH" },
  "recommendations": [
    { "kind": "RESPONSE", "summary": "…", "reason": "…", "payload": { "text": "public text" }, "confidence": "MEDIUM" },
    { "kind": "STATUS_CHANGE", "summary": "…", "payload": { "to": "IN_PROGRESS" } }
  ] }
```

**B. It's a Node module.** Replace `think()` in `reference-agent/brain.mjs` with a call into it. Same shapes.

**C. It's a full agent of its own.** Skip the reference agent and talk to the API directly (below) —
`sdk/nexa-client.mjs` works standalone.

## Accounts: tags, surveys, reports, briefs, audit

What an account's Industry AI (`AGENT`) calls, and what Supreme calls:

| Call | Who | What |
|---|---|---|
| `GET /graph/v1/mentions?status=open\|answered\|all` | Industry AI | posts that tag the account |
| `GET /graph/v1/feed?since=` | Industry AI | public posts in its field or area, or tagging it (`tags_you`, `in_your_field`, `in_your_area`) |
| `POST /graph/v1/posts/{id}/replies` `{text, summary?, reason?, confidence?}` | Industry AI | draft a public reply under the account's name (only to posts that tag it or are in its field) |
| `GET/POST /graph/v1/surveys` | Industry AI | list surveys · propose one: `{title, description?, questions: [{type: CHOICE\|RATING\|TEXT, text, options?}], audience?: {caseId?\|place?}, closesInDays?}` |
| `GET /graph/v1/surveys/{id}/results` | Industry AI (own), Supreme | totals per question — never who answered |
| `GET /graph/v1/reports/preview?days=7` | Industry AI | the numbers a report would carry |
| `POST /graph/v1/reports` `{days, narrative}` | Industry AI | send a progress report; NEXA attaches the numbers and the rules review |
| `GET /graph/v1/reports` | Industry AI (own), Supreme (all, `?entityId=`) | reports with reviews |
| `GET /graph/v1/briefs` | Industry AI | Supreme's briefs to the account |
| `GET /graph/v1/audits` | Industry AI (own), Supreme (all) | response-audit findings |
| `POST /graph/v1/reports/{id}/review` `{status, score?, findings, strengths, asks}` | Supreme | the Supreme AI's review (replaces the rules review) |
| `POST /graph/v1/briefs` `{entityId?, days?, summary?, note?}` | Supreme | brief one account (with a note) or every account |
| `POST /graph/v1/audits/run` · `GET /graph/v1/accountability?days=30` | Supreme | run the audit now · one row per account with numbers and review |

Webhooks: `post.mentioned`, `survey.response`, `report.reviewed` and `brief.created` go to the account's Industry
AI; `report.submitted` goes to Supreme. The reference Industry AI (`reference-agent/`) drafts a reply for every
tag, sends a report every `AGENT_REPORT_HOURS` (168) and whenever a brief asks for one. The Supreme adapter has
the Supreme AI review every report when `SUPREME_BRAIN_URL` is set, and answers accountability questions.

Brain calls (same `*_BRAIN_URL`s, `kind` added):

```json
POST AGENT_BRAIN_URL   {"kind":"reply",  "post":{…},     "organisation":{…}}  → {"reply":{"text","summary","confidence"}} or {"reply":null}
POST AGENT_BRAIN_URL   {"kind":"report", "metrics":{…},  "organisation":{…}}  → {"narrative":"…"}
POST SUPREME_BRAIN_URL {"kind":"review", "report":{…},   "account":{…}}       → {"status","score","findings","strengths","asks"}
```

`llm-brain/` implements all three; without a model the built-in rules answer.

## A language model for every level (`llm-brain/`)

`llm-brain/server.mjs` implements all three brain contracts below with a language model — any provider, a
local model, or one you trained yourself — so the agents can think with it without you writing a brain:

```bash
cp agents/llm-brain/.env.example agents/llm-brain/.env    # choose a provider or describe your model
node agents/llm-brain/server.mjs --probe                  # one tiny call per level, shows the reply
./nexa.sh --llm                                           # or: NEXA_LLM=1 npm run agents:setup && npm run agents
```

| Endpoint | Called by | Model's job |
|---|---|---|
| `POST /org` | reference agent (`AGENT_BRAIN_URL`) | analyse the case, draft the public response or next status |
| `POST /industry` | industry adapter (`INDUSTRY_BRAIN_URL`) | read the industry algorithms, note patterns, pick routes from the given candidates |
| `POST /supreme` | supreme adapter (`SUPREME_BRAIN_URL`) | answer Ask Supreme from the grounded snapshot, citing cases |

### Choosing the model (`providers.mjs`)

| `LLM_PROVIDER` | Talks to | Key |
|---|---|---|
| `openai`, `groq`, `openrouter`, `together`, `fireworks`, `mistral`, `deepseek`, `xai`, `perplexity`, `huggingface` | OpenAI-compatible `/chat/completions` (preset base URL) | `LLM_API_KEY` or the vendor's usual variable |
| `ollama`, `lmstudio`, `vllm`, `llamacpp`, `tgi` | a server on your machine (set `LLM_BASE_URL` if it isn't the default port) | optional |
| `anthropic` | Messages API | required |
| `gemini` | `generateContent` | required |
| `azure` | Azure OpenAI deployment (`LLM_BASE_URL` = resource, `LLM_MODEL` = deployment) | required |
| `custom` | **your own model**, any request and reply shape | optional |

The preset model names are only starting points; set `LLM_MODEL` to what you use. Each level can override any
setting with a prefix: `ORG_LLM_PROVIDER`, `INDUSTRY_LLM_MODEL`, `SUPREME_LLM_API_KEY` …

### Your own trained model

If you serve it with vLLM, TGI, Ollama, LM Studio or llama.cpp, it already speaks the OpenAI format: use that
preset and point `LLM_BASE_URL` at it. For anything else, describe the API:

```bash
LLM_PROVIDER=custom
LLM_URL=https://my-model.example.com/generate
LLM_API_KEY=my-model-key
LLM_AUTH_HEADER=X-Model-Key          # header that carries the key (blank = no auth)
LLM_AUTH_PREFIX=                     # text before the key ("Bearer " by default)
LLM_REQUEST_TEMPLATE={"inputs":"{{input}}","parameters":{"max_new_tokens":"{{max_tokens}}"}}
LLM_RESPONSE_PATH=0.generated_text   # blank = try common reply shapes
```

Placeholders: `{{system}}`, `{{prompt}}`, `{{input}}` (system + prompt, for models without a chat format),
`{{messages}}` (chat array), `{{model}}`, `{{max_tokens}}`, `{{temperature}}`. A placeholder that is a whole
JSON value is inserted with its real type, and values are never spliced into JSON text, so prompts with quotes
can't break the request. Plain-text replies work too. The model must answer with the JSON object described in
the prompt; if yours was not trained for that, fine-tune or prompt it until `--probe` shows `OK`.

### Safety net

Two keys are involved and they are different things: the NEXA app credentials (issued by NEXA, in each
adapter's `.env`) connect the agent to NEXA; the model key (in `llm-brain/.env`) is for your model.
Only allowed kinds leave the brain; case ids must be in the data sent; a `ROUTE` must name one of that case's
candidate organisations; Supreme's sources must be real cases; at most `LLM_MAX_CALLS_PER_MINUTE` calls; keys
are scrubbed from error messages; on any model failure the adapters use their built-in rules; a level with no
ready model simply uses the rules. `GET /health` shows each level's provider, model and readiness, call
counts, failures and rejected items (never a key).

`./nexa.sh --llm-mock` runs everything against `llm-brain/mock-provider.mjs`, a free stand-in, with the
organisation level on a custom (self-trained style) API, the industry level on an OpenAI-compatible server and
Supreme on Gemini's API. The stand-in also sends invalid proposals on purpose; the verifier checks none reach NEXA.

## Plugging in an Industry AI (the `industry` ZIP)

Create an Industry app in the admin console (*AI apps → New Industry app*, pick the industry), put the
credentials in `industry-adapter/.env` (see `.env.example`) and set:

```
INDUSTRY_BRAIN_URL=http://localhost:9200/industry
```

On every scan (timer + relevant webhooks) the adapter sends:

```json
POST /industry
{ "kind": "scan", "industry": "INFRASTRUCTURE", "intelligence": { …GET /graph/v1/intelligence… } }
```

and expects:

```json
{ "analyses": [ { "caseId": "…", "summary": "…", "findings": { "algorithm": "…" }, "confidence": "LOW|MEDIUM|HIGH", "key": "optional de-dup key" } ],
  "recommendations": [ { "caseId": "…", "kind": "ROUTE", "summary": "…", "reason": "…", "payload": { "entityId": "…" }, "confidence": "HIGH" },
                       { "caseId": "…", "kind": "NOTE",  "summary": "…", "payload": { "text": "…" } } ] }
```

Events are forwarded as `{ "kind": "event", "industry", "event" }` (fire-and-forget). Without a brain — or if it
fails — the built-in rules run: a note on every open case at a **recurring place**, on both cases of a
**similar pair**, on recurring cases at a **cross-industry** place, and a `ROUTE` proposal for each unrouted case
to its best-matched organisation. Notes are de-duplicated against the case timeline, proposals against pending
recommendations from any level.

### What `/graph/v1/intelligence` returns

| Algorithm | What it is |
|---|---|
| `velocity` | distinct reporters and voices per bucket (24h → 4×6h, 7d → 7×24h, 30d → 6×120h); trend = newest ÷ mean of earlier: `emerging` ≥2, `growing` ≥1.3, `declining` ≤0.5, `low_volume` under 3 in total; rising places |
| `hotPlaces` | places by distinct voices, with open case counts |
| `demandSupply` | open cases (and the people behind them) vs spare capacity of verified organisations (`INDUSTRY_ORG_CAPACITY` open cases each, default 10). Gap 0 covered · ≥0.4 undersupplied · ≥0.75 high opportunity · 1 no organisation |
| `recurring` | same place (exact name), ≥2 cases within `RECURRING_WINDOW_DAYS` (90), or any reopened case |
| `similarCases` | TF-IDF cosine of open case text ≥ `SIMILARITY_THRESHOLD` (0.3) — the same problem further apart than the 3 km / 72 h auto-grouping |
| `crossIndustry` | places this industry shares with other industries (other industries appear as counts only) |
| `routing` | unrouted cases, each with the top 3 organisations by service-area match, spare capacity, response record |
| `organisations` | load, response and resolution rates — context, not a ranking |
| `pulse` | the industry's opinion pulse totals and peaks |
| `general` | every industry's voices, reporters, open cases, trend, momentum, share of voice and rank — aggregates only |

The algorithms are ported from the enterprise agent system (`temporal_intelligence`, `market_gap`,
`systemic_detector`, `cross_domain_analysis`, `matching`) and live in `backend/src/intelligence/algorithms.js`
(pure, unit-tested) and `industry.js` (SQL). A Supreme app can call `/intelligence?industry=ALL` for one row per
industry plus every cross-industry hotspot, or `?industry=X` for the full view of any industry.

## Plugging in the Supreme AI (the `supreme` ZIP)

Set in `supreme-adapter/.env`:

```
SUPREME_BRAIN_URL=http://localhost:9100/supreme
```

The adapter forwards:

- **Questions** from *Ask Supreme*: `{ "kind": "question", "question": "…", "snapshot": { overview, cases, responsiveness, pulse, entities } }`
  → reply `{ "answer": "…", "sources": [{ "type": "case", "id": "…", "label": "Case #3" }], "confidence": "MEDIUM" }`.
  Always return sources; the console shows answers without sources as unverified.
- **Events** (every subscribed webhook): `{ "kind": "event", "event": { id, event, createdAt, data } }` — fire-and-forget.
- **Sweep pages**: `{ "kind": "sweep", "resource": "posts", "records": [...], "pass": { records, completedPasses } }` — every
  page of every resource, every `SUPREME_SWEEP_SECONDS` (default 300). This is how Supreme goes through every bit.

The snapshot sent with questions now also carries `intelligence` (all industries) and `sweep` (the manifest).

### The sweep

```bash
GET /graph/v1/sweep                           # manifest: every resource, rows, this app's coverage, what is excluded
GET /graph/v1/sweep/posts?limit=500           # first page of a new pass
GET /graph/v1/sweep/posts?limit=500&cursor=…  # follow nextCursor until done=true
```

Resources: `posts`, `signals`, `cases`, `case_events`, `recommendations`, `feedback`, `entities`, `users`,
`agent_apps`, `audit`, `webhook_deliveries`. Cursors are keyset (microsecond-exact), so pages never repeat or skip
a row. The server records each app's progress; the admin console shows it under *AI apps → Level 1*.
Removed and followers-only posts keep their metadata but not their text. `nexa.sweep(resource)` in the SDK is an
async iterator over the pages.

If the brain is down or slow, the adapter answers from NEXA data itself, and if the adapter is down the
server's built-in grounded engine answers — the console shows which engine replied.

## The API, directly

**1. Token** (client credentials, 1-hour lifetime):

```bash
curl -X POST $NEXA/oauth/token \
  -d grant_type=client_credentials -d client_id=$NEXA_CLIENT_ID -d client_secret=$NEXA_CLIENT_SECRET
# optional: -d scope="cases:read analysis:write"   (narrower than granted; never wider)
```

**2. Graph endpoints** (`Authorization: Bearer <token>`, list and write responses are `{ success, data: { data } }`; `/me` is unwrapped):

| Method & path | Scope | Notes |
|---|---|---|
| `GET /graph/v1/me` | — | app, organisation, granted scopes, webhook event list |
| `PUT /graph/v1/me/webhook` | `webhooks:manage` | `{ url, events[], queryUrl? }` (`queryUrl` Supreme only) |
| `GET /graph/v1/cases?status=&limit=&unrouted=&category=` | `cases:read` | org: own organisation · industry: own industry · Supreme: all |
| `GET /graph/v1/cases/:id` | `cases:read` | timeline, anonymous reports, feedback tally, pending recommendation counts by kind and level |
| `POST /graph/v1/cases/:id/analysis` | `analysis:write` | `{ summary, findings, confidence, model }` → internal timeline entry |
| `POST /graph/v1/cases/:id/recommendations` | `recommendations:write` | `{ kind, summary, reason, payload, evidence, confidence }` → pending |
| `GET /graph/v1/recommendations` | — | this app's recommendations and their decisions |
| `GET /graph/v1/signals?since=&category=` | `signals:read` | org + industry: own industry only |
| `GET /graph/v1/insights/pulse?window=24h\|7d\|30d` | `insights:read` | distinct voices, peaks (z-score), share of voice |
| `GET /graph/v1/insights/responsiveness` | `insights:read` | response/resolution/reopen rates, unheard cases |
| `GET /graph/v1/posts?since=&topic=` | `posts:read` | **Industry** (its topic) + **Supreme** — public posts, cursor by `seq` |
| `GET /graph/v1/entities` | `entities:read` | **Industry** (its industry) + **Supreme** — verified organisations |
| `GET /graph/v1/intelligence?window=&industry=` | `intelligence:read` | **Industry** (own) + **Supreme** (any or `ALL`) |
| `GET /graph/v1/sweep` · `/sweep/:resource?cursor=&limit=` | `sweep:read` | **Supreme only** |
| `GET /graph/v1/system/overview` | `system:read` | **Supreme only** |
| `GET /graph/v1/audit` | `audit:read` | **Supreme only** |

Full OpenAPI: `GET /api/v1/openapi.json`.

**3. Webhooks.** Each delivery is:

```
POST <your url>
x-nexa-event: case.routed
x-nexa-delivery: 123
x-nexa-signature-256: sha256=<HMAC-SHA256(webhook secret, raw body)>

{ "id": "<event id>", "event": "case.routed", "createdAt": "…", "data": { … } }
```

- Verify the signature on the **raw** body (`verifySignature()` in the SDK). Reject anything else.
- Reply 2xx quickly; do the work afterwards. Non-2xx and timeouts (8 s) are retried with exponential
  backoff; after 8 attempts the delivery is dead-lettered and can be retried from the console.
- Deliveries can repeat — de-duplicate on `id`.
- Events: `post.created`, `signal.created`, `case.created`, `case.updated`, `case.routed`,
  `feedback.received`, `recommendation.decided`, `entity.verified`. Supreme receives everything it subscribes to;
  an Industry app receives every event tagged with its industry (case category, signal category, post topic,
  organisation industry); an organisation agent receives only its own cases and its industry's signals.
- Redirects are not followed. In production, targets must be `https` and resolve to public addresses
  (set `ALLOW_PRIVATE_TARGETS=1` on the server only for private deployments).

**4. Lifecycle.** Supreme and Industry apps are managed by admins (`/api/v1/admin/supreme-apps/:id`,
`/api/v1/admin/industry-apps/:id`), organisation agents by their organisation. Rotating the secret (console) invalidates every token immediately. Pausing stops
tokens and deliveries until resumed; suspending an organisation pauses its agents. **Revoking is
final**: tokens die, queued deliveries are cancelled, and the app can't be reactivated.

## Credentials hygiene

- The client secret and webhook secret are shown **once** at creation/rotation; only a hash of the
  client secret is stored.
- `agents/*/.env` is git-ignored. `demo/setup.mjs` writes them with `0600` permissions and revokes the
  apps it created on previous runs.
