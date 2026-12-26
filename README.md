<p align="center"><img src="brand/nexa-mark.svg" width="72" alt="NEXA"></p>

<h1 align="center">NEXA</h1>
<p align="center"><b>A social network that works without the Internet, and makes every citizen's voice count once.</b></p>

NEXA looks and feels like X/Twitter: a feed, posts, replies, likes, profiles, verified accounts.
Underneath it is built for the moments ordinary social media fails:

- **Phones talk to each other directly.** Posts travel phone-to-phone over Bluetooth / Wi-Fi Direct
  with no Internet, and any phone that gets a connection uploads what it carried for everyone else.
- **Problems don't need to go viral to be heard.** When a post describes a real issue, the author can
  report it as a *signal*. Signals about the same problem are grouped into a public *case*, routed to
  a verified organisation, and tracked in the open until the community confirms it's actually fixed.
- **Volume is counted in people, not likes.** Opinion Pulse counts distinct voices, detects
  statistically unusual peaks, and shows which cases are being ignored.
- **Every account has an Industry AI; Supreme holds them all to account.** Companies, NGOs, government
  offices and public representatives each get an AI that handles their cases, tags, surveys and progress
  reports. **Supreme** tracks every public post, matches problems to accounts, reviews every report, sends
  every account a brief and audits every public response. AI drafts; people approve.

> Status: the backend, web consoles, three-level AI integration and the simulator run end-to-end, are
> covered by 96 automated tests, and are verified live by one command (`./nexa.sh`, 50+ checks). The Android app is fully written but has **not yet been compiled** (the build environment used
> to write it cannot download the Android SDK); the first build runs in GitHub Actions or Codespaces.
> See [Status](#status).

---

## One command

```bash
./nexa.sh                  # checks, tests, launches everything, verifies every surface, keeps running
./nexa.sh --ci             # same, then stops and exits with the result
./nexa.sh --scale city     # bigger simulation: small (default) | city | metro
./nexa.sh --fresh          # remove simulated data and reload the demo data first
./nexa.sh --apk            # also build the Android APK
```

It needs Node 20+ and PostgreSQL (if Postgres isn't reachable and Docker is available, it starts
`docker-compose.dev.yml`). In order it: installs dependencies · creates the databases · lints · checks the
phone/server classifier · runs the test suite · migrates and seeds · starts the API and console · creates and
starts one AI per level · runs `scripts/verify.mjs`, which checks the platform, accounts, the citizen loop, the
mesh relay, the live three-level loop, the Supreme sweep and privacy fences, every simulator problem through
every level, a full-scale simulated city with timing budgets, and every dashboard endpoint. Logs and a JSON
report land in `.run/`. The one thing it can't do without hardware is a Bluetooth test on real phones.

### Keys: which ones you need

There are two different kinds, and they're easy to mix up:

| Key | What it's for | Where it comes from | Needed? |
|---|---|---|---|
| **NEXA app credentials** (`client_id` + `client_secret` → short-lived token) | lets an AI *connect to NEXA* and act on the Graph API | NEXA issues them: admin console → AI apps (Supreme, Industry) or org panel → AI agent. `./nexa.sh` creates them for you in `agents/*/.env` | **Always**: this is how every AI connects |
| **Model key** | lets the AI *think with a language model* | any provider you choose, or your own trained model | **Only for `--llm`** (not needed for local models) |

The three AIs are agents either way: they get events, read the data, decide and act through the API (as
proposals a person approves). Without a model they decide with built-in rules and statistics; with
`--llm` they decide with a language model, through `agents/llm-brain`:

```bash
cp agents/llm-brain/.env.example agents/llm-brain/.env   # pick a provider, or describe your own model
node agents/llm-brain/server.mjs --probe                 # one test call per level
./nexa.sh --llm            # the levels think with the model
./nexa.sh --llm-mock       # the same wiring with a free stand-in (no key, no cost)
```

Supported: any OpenAI-compatible API (OpenAI, Groq, OpenRouter, Together, Fireworks, Mistral, DeepSeek, xAI,
Perplexity, Hugging Face; presets fill in the URL), local servers (Ollama, LM Studio, vLLM, llama.cpp, TGI),
Anthropic, Gemini and Azure OpenAI natively, and **your own trained model** with `LLM_PROVIDER=custom`: give
its URL, which header carries its key, a JSON request template and where the text is in the reply. Each level
can use a different model (`ORG_LLM_*`, `INDUSTRY_LLM_*`, `SUPREME_LLM_*`), e.g. your model for organisations
and a hosted one for Supreme. The brain checks every model answer before NEXA sees it (allowed kinds only, real case and
organisation ids only), caps spending with `LLM_MAX_CALLS_PER_MINUTE`, and falls back to the built-in rules if
the model fails. Model keys stay in `agents/llm-brain/.env`, never in NEXA's database or the app.

**The Android app does not need rebuilding for any of this**: the server changes are additive and the app's
API is unchanged. It does still need its first compile (see [Getting the APK](#getting-the-apk)).

## Put it in a new GitHub repository

```bash
bash scripts/new-repo.sh              # private repo "nexa" (uses the GitHub CLI; signed in already in Codespaces)
bash scripts/new-repo.sh my-name --public
```

It commits everything except secrets (`.env`, keystores, demo credentials; it refuses if one slips in) and
pushes. Without the GitHub CLI it prints the three manual steps. Once pushed, Actions run the tests, the
full-system check and the APK build.

## Using it day to day

**Start, stop, restart**

```bash
./nexa.sh --no-sim            # start everything; Ctrl+C stops it
./nexa.sh --no-sim --fresh    # same, with fresh demo data
./nexa.sh --llm-mock --no-sim # same, with the free stand-in language model
./nexa.sh --llm --no-sim      # same, with your language model (see below)
docker compose -f docker-compose.dev.yml restart   # if Postgres or Redis misbehave
```

`nexa.sh` makes ports 8080 and 8081 public in Codespaces and prints the three addresses:

| Who | Where | Sign in |
|---|---|---|
| Supreme team | **Supreme console**: `https://<codespace>-8080.app.github.dev/console/` | `admin@nexa.local` / `nexa-admin-123` |
| Accounts (companies, NGOs, offices, representatives) | **Industry portal**: `https://<codespace>-8081.app.github.dev/` | `ward_office`, `infra_ops`, `route_ops` / `nexa-demo-123` |
| Citizens | **the app**: server `https://<codespace>-8080.app.github.dev` | `maya`, `tony`, `anna`, `rahul`, `arjun` / `nexa-demo-123`, or create an account |

To bake your server into the APK so phones need no setup:
`gh variable set NEXA_API_URL --body "https://$CODESPACE_NAME-8080.app.github.dev"` (the next APK build uses it).
On the sign-in screen the app checks the server and says exactly what is wrong (emulator-only address, private
Codespaces port, server down) and offers one-tap demo accounts.

**Supreme console**

| Page | What it is for |
|---|---|
| Overview | people heard, open and unheard problems, the report → confirmed-fix funnel, the map |
| Problems | every open problem and the account it is matched to; unmatched ones show ranked candidates and why; *Match*, *Close* |
| Accounts | every account's numbers, review, reports, briefs and audit; *Run audit now*, *Send briefs to all* |
| Data | everything collected (people, posts, reports, cases, tags, survey answers) by day, hour, sector, place, intent, severity, sentiment and the words people use; filters and CSV |
| Simulate | *Make a problem*: create a real problem, choose the account that should fix it, then work it in the Industry portal · *Live city*: a demo city that keeps producing problems so you can watch the whole loop · *Full-scale data*: 300 → 40,000 people · *Remove simulated data* |
| Ask Supreme | questions in plain language |
| Approvals · Cases · Organisations · People · Moderation · AI apps · Sectors · System | the rest of the work |

**Industry portal** (its own port and interface): *Inbox* (AI drafts to approve, tags to answer, cases waiting),
*Cases*, *Data* (the account's own field, area and tags), *Surveys*, *Supreme* (briefs, reports, audit), *Settings*
(connect the Industry AI, autopublish).

**A quick check by hand**

1. Console → Simulate → *Make a problem*: pick a problem, pick the account that should fix it, press **Create this problem**.
   Then open the Industry portal as that account: the case is in its Inbox with a drafted answer to approve.
2. Console → Problems: simulated problems appear matched or with candidates. Data: the numbers grow.
3. App as `maya`: post `@cityinfra the drain is blocked, please fix it`. Portal as `infra_ops`: the drafted reply
   is in Inbox; approve it; the reply shows in the app under the account.
4. Simulate → *Remove simulated data* when you are done.

## Command center and simulator

- **Live**: a simulated city that keeps running through the real services; people post and report, tag
  accounts, Industry AIs draft, simulated people approve, accounts work cases, the community confirms or
  disputes fixes, Supreme reviews reports, audits and briefs. Counters, a live map, a filterable event
  stream, activity per actor and the report → confirmed-fix funnel update in real time. Slow · normal · fast;
  it stops by itself after an hour (`LIVE_SIM_MAX_MINUTES`).
- **Command center** (the console's landing page): people heard, reports, open and unheard cases, the
  accountability funnel (reported → routed → answered → work done → fixed → confirmed by the people who
  reported it), a map of open cases, the three AI levels and which industries have an Industry AI, a
  pulse wall (people per industry per day) and the week's voice curve with detected peaks.
- **Simulator → One problem:** pick a problem (or write the post yourself), a place, how many people report
  it, repeat reports, bystanders, likes, and what happens after the work (fixed · partly · claimed fixed but
  isn't · left open). It writes the posts and reports through the real services, counts every voice once,
  and walks the case through the Industry AI, a person, the organisation AI, a person, the work, the
  community's verdict (and a reopen if they disagree) and Supreme, every step shown with its numbers.
- **Simulator → Full-scale city:** neighbourhood (300 people), city (3,000) or metro (12,000) over up to
  30 days: organisations, everyday posts, problems with a realistic spread of voices, cases worked the way
  organisations would, a planted flood surge, likes and follows. Then every algorithm is timed on that
  volume and every number is counted. `npm run sim -- load --scale metro` does the same from a terminal.
- Simulated rows are tagged, never sent to connected AI, and removable in one click (*Remove simulated
  data*). The simulator is off in production unless `SIMULATOR=1`.

## Contents

- [What's in the repo](#whats-in-the-repo)
- [Quick start (Codespaces)](#quick-start-codespaces)
- [Quick start (your own machine)](#quick-start-your-own-machine)
- [Getting the APK](#getting-the-apk)
- [How it works](#how-it-works)
- [Plugging in your AI](#plugging-in-your-ai)
- [Consoles](#consoles)
- [API](#api)
- [Configuration](#configuration)
- [Security and privacy](#security-and-privacy)
- [Testing](#testing)
- [Deploying](#deploying)
- [Status](#status)
- [Principles](#principles)

## What's in the repo

```
NexaApp/            Android app (Kotlin, Jetpack Compose): mesh + social + civic
backend/            API server (Node 20, Express, PostgreSQL, optional Redis)
console/public/     Admin + Supreme console (incl. Industries) and verified-organisation panel (served at /console/)
agents/             Agent Connect SDK, Supreme adapter (L1), Industry adapter (L2), reference org agent (L3), demo scripts
shared/             Files both the phone and the server read (classifier lexicon + parity fixtures)
brand/              Logo (SVG/PNG) and font licence
scripts/            android-sdk.sh: install the Android SDK and build the APK without sudo
.github/workflows/  Android APK build, backend tests + container image
```

## Quick start (Codespaces)

No dev container: Codespaces boots GitHub's default image (Node, Docker, git) and `nexa.sh` does the rest,
so a failing setup script can never stop the Codespace from starting.

1. **Code → Codespaces → Create codespace on main.**
2. In the terminal: `./nexa.sh` (starts Postgres + Redis in Docker, installs, tests, launches, verifies).
3. Open the **Ports** tab → port **8080** → open in browser → you land on `/console/`.
   - Admin: `admin@nexa.local` / `nexa-admin-123`
   - Verified organisation: `infra_ops` / `nexa-demo-123`
   - Citizens (for the app): `tony`, `anna`, `rahul`, `maya`, `arjun` / `nexa-demo-123`
4. The three AI levels are already running. To watch the loop step by step: `cd backend && npm run demo:loop`
5. To use the phone app against this Codespace, set port 8080's visibility to **Public** and enter the
   URL printed at startup (`https://<codespace>-8080.app.github.dev`) in the app's **Settings → Server**.

## Quick start (your own machine)

Requirements: Node 20+, PostgreSQL 14+ (Redis optional).

```bash
docker compose -f docker-compose.dev.yml up -d --wait   # Postgres + Redis (or use your own)
cd backend
npm ci
export DATABASE_URL=postgres://localhost:5432/nexa   # adjust credentials
npm run migrate
npm run seed -- --reset                      # demo data, all marked DEMO
npm start                                    # http://localhost:8080/console/
```

Everything in one command with Docker:

```bash
JWT_SECRET=$(openssl rand -hex 32) ADMIN_PASSWORD='choose-one' docker compose up -d --build
```

## Getting the APK

**From GitHub Actions (recommended).** Every push that touches `NexaApp/` runs **Android APK**:
unit tests, then a debug and a release APK, uploaded as the artifact `nexa-apk-<run>`.
Run it by hand from **Actions → Android APK → Run workflow** and optionally enter the server URL to
bake in (it can always be changed in the app's Settings).

- `nexa-<run>-dev.apk`: debug build, installs *next to* the release build (`com.nexa.app.dev`).
- `nexa-<run>.apk`: release build. Signed with the debug key unless you add these repository secrets:
  `NEXA_KEYSTORE_BASE64` (base64 of your `.jks`), `NEXA_KEYSTORE_PASSWORD`, `NEXA_KEY_ALIAS`,
  `NEXA_KEY_PASSWORD`. Optional repository variable `NEXA_API_URL` sets the default server.

**In Codespaces:**

```bash
bash scripts/android-sdk.sh           # installs the SDK in ~/android-sdk, runs unit tests, builds NexaApp/dist/nexa-dev.apk
bash scripts/android-sdk.sh release   # also the release APK
```

**Install:** copy the APK to the phone and open it (allow "install unknown apps"), or `adb install -r nexa-dev.apk`.
On first launch, grant the Bluetooth / Nearby devices / location permissions; Android requires them for
phone-to-phone discovery. Without them the app still works online.

## How it works

### The two layers

| | Mesh (phone ↔ phone) | Cloud (phone ↔ server) |
|---|---|---|
| Needs Internet | No | Yes |
| Transport | Google Nearby Connections (BLE discovery, Bluetooth / Wi-Fi Direct transfer) | HTTPS |
| Carries | Text posts (≤ 1000 chars), author name, place, signature | Everything: posts, images, replies, likes, follows, signals, cases |
| Delivery | Store-and-forward, max 5 hops, catch-up when a phone comes into range, duplicates dropped by post id | Idempotent writes (client-generated ids), retried from an on-phone queue |
| Trust | Each post is signed with the phone's own key (ECDSA P-256 in the Android Keystore); tampered posts are rejected | The server pins each phone's key on first use and marks posts SIGNED / UNKNOWN KEY / INVALID |

A phone that receives a mesh post and later gets a connection **uploads it on behalf of its author**.
The author is credited (not the carrier) when their phone has signed in to NEXA at least once;
otherwise the post appears under an unclaimed mesh identity. This is how a village with one connected phone reaches
everyone else.

The app never pretends: posts are labelled MESH (with hop count), ON THIS PHONE, QUEUED FOR UPLOAD,
SIGNED or DEMO, and the Network screen shows exactly what the radios and the server are doing.
NEXA is **not** an emergency service; critical reports show a "call 112" warning.

### From a post to a fixed problem

```
post ──(author confirms "report as signal")──▶ signal ──▶ case (signals about the same thing, same place, grouped)
     ──▶ routed to a verified organisation ──▶ acknowledged ──▶ in progress ──▶ action taken
     ──▶ resolved / partially resolved / unresolved ──▶ community feedback ("did it get better?")
     ──▶ closed, or reopened if most people say no
```

- **Lens** (the classifier) reads every post on the phone and on the server with the same rules
  (`shared/lens-lexicon.json`), so a phone with no Internet makes the same suggestion the server would.
  It only *suggests*; the author decides.
- **Grouping:** signals in the same category within 3 km and 72 h join one case. Confidence grows with
  the number of **different people** reporting, not the number of reports.
- **Every step is public** on the case timeline (except internal notes and AI analysis). Reporters are
  notified when an organisation responds or the status changes.
- **Reopening:** if enough people say the fix didn't work, a reopen recommendation goes to the admin
  queue (or reopens automatically with `REOPEN_POLICY=auto`).

### Opinion Pulse and peaks

- Counts **distinct voices** per hour/day; likes and reposts are never counted.
- A **peak** is a bucket whose voices are ≥ 2.5 standard deviations above the trailing baseline *and*
  come from at least 3 people. Each peak lists the topics and places driving it.
- **Responsiveness** reports response rate, resolution rate, reopen rate, median hours to respond and
  resolve, and the "unheard" list: cases with no official response after 24 h, loudest first.
- The home feed isn't ranked by engagement either: posts describing issues are lifted by severity.

## Plugging in your AI

NEXA exposes an Instagram-Graph-style API (**Agent Connect**): client credentials → short-lived token →
scoped `/graph/v1` endpoints → HMAC-signed webhooks.

| | Supreme | Industry AI (one per account) | Sector desk (optional) |
|---|---|---|---|
| Who | NEXA itself | every verified **company, NGO, government office or public representative** | a Supreme helper for one sector |
| Created by | an admin (AI apps) | the account (org panel → Industry AI) | an admin (AI apps) |
| Handles | tracks every public post and record (`/sweep`), matches problems to accounts, reviews every progress report, sends every account a brief, audits every public response | the account's cases, posts that **tag** it (`@handle`), posts in its field and area; drafts responses and replies, runs **surveys**, sends **progress reports** to Supreme, reads Supreme's **briefs** and audit findings | every case in one sector across all accounts; routing proposals and pattern notes |
| Proposes | everything incl. routing and reopening; answers **Ask Supreme** | responses, replies, surveys, status changes, notes | notes, routing inside its sector |
| Your AI plugs in via | `SUPREME_BRAIN_URL` (`agents/supreme-adapter`) | `AGENT_BRAIN_URL` (`agents/reference-agent`) | `INDUSTRY_BRAIN_URL` (`agents/industry-adapter`) |

A person approves what an Industry AI drafts, unless the account turns on **autopublish** for replies and
responses; those posts are labelled "written by its Industry AI" and Supreme audits every one. Surveys,
status changes and routing always wait for a person. Every account is held to the same rules, whatever its
kind: responsiveness and follow-through, never opinions or politics. No AI ever sees reporter identities,
emails, credentials, device keys or anyone's private data; survey answers are only ever shown as totals.

The full contract, payload shapes and algorithm definitions are in **[agents/README.md](agents/README.md)**.

### Accounts and accountability, end to end

1. **Tag**: someone posts `@cityinfra the drain is overflowing`. The account is notified and its Industry AI
   gets `post.mentioned`, drafts a reply, the account approves it, and the reply appears under the account's
   name. Unanswered tags older than 48 h become an audit finding.
2. **Survey**: the account (or its AI, with approval) asks everyone, one place, or the people on one case.
   Each person answers once in the app (Alerts → Surveys); the account sees totals.
3. **Progress report**: weekly by default. NEXA computes the numbers (cases, first-answer times, fixes
   confirmed or disputed by the people who reported them, tags answered, survey answers, open audit findings);
   the account or its AI writes the narrative. Supreme reviews it: on track · needs attention · failing · quiet.
4. **Audit**: every 30 minutes Supreme checks every public response: no answer after 24 h, late answers,
   missed "within N hours" promises, the same words on many cases, fixes the community disputes, no update for
   a week, tags left unanswered. Findings clear when fixed; history stays.
5. **Brief**: every 24 hours Supreme sends each account what was matched to it, what is waiting, its audit
   findings and what Supreme asks of it. Admins see all of it under **Accountability**.

## Consoles

Served by the backend at **`/console/`** (no build step). The same login page routes by role.

**Admin + Supreme** (`ADMIN`): command center · simulator · accountability (every account's reports, briefs and audit) · system overview with live Opinion Pulse, peaks and responsiveness ·
Ask Supreme (grounded answers with sources) · Industries (every algorithm, for all industries or one) · cases (route, change status, publish official updates,
see reporters) · approvals queue for every AI recommendation · organisation verification ·
people (suspend/reinstate) · moderation (removal requires a reason) · AI apps by level (Supreme with sweep
coverage, Industry per industry, organisation agents; credentials shown once, rotate, pause, revoke, webhook +
query URL) · webhook deliveries (retry dead letters) ·
append-only audit log · system health · live event rail.

**Verified organisation** (`VERIFIED`): overview of its own cases and how quickly it responds ·
pulse for its industry · cases routed to it plus read-only "emerging in our field" · respond publicly,
add internal notes, move a case forward · approve or edit its AI agent's drafts · connect and manage
its AI agent.

Citizens apply for organisation verification from the app (Settings → Verified organisation).

## API

- REST: `/api/v1`, OpenAPI document at **`GET /api/v1/openapi.json`** (also uploaded by CI).
- Agent Connect: `/oauth/token`, `/graph/v1/*`, see [agents/README.md](agents/README.md).
- Live events: WebSocket `/ws?token=<access token>`.
- Health: `/health` (liveness), `/ready` (database + Redis).

Every response uses one envelope: `{ "success": true, "data": …, "requestId", "timestamp" }` or
`{ "success": false, "error": { "code", "message", "details" } }`. Validation errors are `422`.

| Area | Main endpoints |
|---|---|
| Auth | `POST /auth/register`, `/auth/login` (email or handle), `/auth/refresh` (rotating; reuse revokes the session family), `/auth/logout` |
| Devices & sync | `POST /devices` (pins the phone key), `POST /sync/push` (posts incl. mesh relays, signals, likes), `GET /sync/pull` |
| Social | `GET /feed?tab=for_you\|following\|mesh\|issues`, `POST /posts`, `GET /posts/:id`, likes, bookmarks, replies, follows, blocks, `GET /search`, `GET /notifications`, `POST /media` |
| Civic | `POST /signals`, `GET /signals/mine`, `GET /cases`, `GET /cases/:id`, `POST /cases/:id/feedback`, `POST /entities/apply` |
| Transparency | `GET /insights/pulse`, `GET /insights/responsiveness`, `GET /trends` |
| Organisation | `/verified/overview`, `/verified/cases`, status + updates, recommendations, agent apps, deliveries |
| Admin | `/admin/overview`, `/admin/supreme/query`, `/admin/intelligence`, cases, routing, recommendations, entities, users, posts, supreme + industry apps (incl. sweep coverage), webhooks, audit, health |

## Configuration

Server environment variables (defaults are for development only):

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://nexa:nexa@localhost:5432/nexa` | **required in production** |
| `JWT_SECRET` | dev value | **required in production, ≥ 32 characters** |
| `REDIS_URL` | *(empty)* | optional; without it rate limits are in-memory and `/ready` reports DEGRADED |
| `PORT` | `8080` | |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@nexa.local` / `nexa-admin-123` (dev) | first admin, created on boot if none exists; no default password in production |
| `PUBLIC_BASE_URL` | *(empty)* | used for absolute image URLs |
| `CORS_ORIGINS` | `*` | comma-separated |
| `UPLOAD_DIR` | `backend/uploads/` | images (JPEG metadata incl. GPS is stripped) |
| `ACCESS_TTL_SEC` / `REFRESH_TTL_DAYS` / `AGENT_TOKEN_TTL_SEC` | 900 / 30 / 3600 | |
| `REOPEN_POLICY` | `recommend` | `auto` reopens without admin approval |
| `REOPEN_NO_THRESHOLD` | `3` | "no" answers needed |
| `CLUSTER_RADIUS_KM` / `CLUSTER_WINDOW_HOURS` | `3` / `72` | signal grouping |
| `UNHEARD_AFTER_HOURS` | `24` | |
| `WEBHOOK_MAX_ATTEMPTS` | `8` | then dead-lettered |
| `AUDIT_INTERVAL_MINUTES` | `30` | how often Supreme audits every public response (0 = off) |
| `BRIEF_INTERVAL_HOURS` | `24` | how often Supreme sends every account a brief (0 = off) |
| `INDUSTRY_PORTAL_PORT` | `8081` | the Industry portal's own port (0 = only at `/industry/` on the main port) |
| `SIMULATOR` | on in dev, off in production | `1` enables the simulator (it writes simulated data) |
| `INDUSTRY_ORG_CAPACITY` | `10` | open cases one organisation is assumed to carry (demand vs supply gap) |
| `RECURRING_WINDOW_DAYS` | `90` | same place, same industry, ≥ 2 cases in this window → recurring |
| `SIMILARITY_THRESHOLD` | `0.3` | TF-IDF cosine for "possibly the same problem" |
| `ALLOW_PRIVATE_TARGETS` | on in dev, off in production | allow agent webhooks / query URLs on private networks |
| `DISABLE_WORKERS` | - | `1` stops the webhook dispatcher (tests) |

App: the default server URL is baked in at build time from `NEXA_API_URL` (or `-PnexaApiUrl=`),
`http://10.0.2.2:8080` otherwise (the Android emulator's view of your computer), and can be changed in
Settings. Plain `http` is only permitted in the debug build.

## Security and privacy

- Passwords: bcrypt. Access tokens: 15-minute JWTs. Refresh tokens: stored hashed, rotated on every use;
  presenting an old one revokes the whole session family.
- Agent client secrets and webhook secrets are shown once; client secrets are stored hashed.
  Rotation kills existing tokens; revocation is final.
- Agents never receive reporter identities, device ids or emails (scrubbed server-side), and organisations
  don't see who reported. There are no private messages yet; when they arrive they stay out of every AI
  pipeline by design.
- AI analysis is internal and labelled "not a verified fact"; AI can't publish or change anything
  without human approval.
- The audit log is append-only at the database level (a trigger rejects updates and deletes).
- Outbound calls to agent-supplied URLs don't follow redirects and, in production, must be `https` and
  resolve to public addresses.
- Rate limits on auth, posting, signals, search, uploads and Graph writes (Redis-backed when available).
- Uploaded images are checked by their bytes, not the declared type; JPEG metadata (including GPS) is removed.
- Signing key: generated inside the Android Keystore, never exported. The mesh signature proves a post
  wasn't altered; the server's key pinning proves which phone wrote it.
- Session tokens on the phone live in app-private storage (excluded from backup).

## Testing

```bash
cd backend
npm test              # 96 tests against the nexa_test database
npm run verify        # live checks against a running server (./nexa.sh runs this for you)
npm run sim -- load --scale city     # full-scale simulation from the terminal
npm run sim -- scenarios             # every problem through all three levels
npm run sim -- clear                 # remove simulated data
npm run lint          # syntax (incl. console modules) + repo rules (no secrets in logs, etc.)
npm run lexicon:check # phone and server classifier are in sync
```

Covered: classifier, peak maths, case grouping, the case state machine and who may move it, device
signatures (including Android-format signatures), refresh-token reuse detection, device key pinning,
idempotent posting, feed ranking and pagination, blocks and visibility, the full civic loop with
optimistic locking and reopening, offline sync (mesh relays credited to the real author, tampered posts
rejected, out-of-order signals retried, clock skew), Agent Connect scopes, cross-organisation access
refusals, all three AI levels (what each can read and propose, industry-only routing, other industries as
aggregates only), the industry algorithms (trend, gap, similarity, routing match), the Supreme sweep (every
resource end to end, no duplicate or skipped rows, coverage, no private field in any page, removed-post text
hidden), industry webhook targeting, the simulator (every template classified correctly, counting, all three levels,
reopening, unserved industries, manual approval, silence towards connected AI, a full-scale run, clean-up
that leaves real data intact), secret rotation, final revocation, signed webhooks with retry and
dead-lettering, the audit log's immutability, image metadata stripping, and the outbound-URL guard.

Android unit tests (`NexaApp`, run by CI and `scripts/android-sdk.sh`): relay rules (including catch-up), message
format and compatibility with older phones, signature verification, and classifier parity with the
server over the shared fixtures.

**Manual two-phone test (no Internet):** put both phones in airplane mode and turn Bluetooth back on,
open NEXA on both (continue offline or signed in), wait for the Mesh tab to show the other phone as
connected, post from one; it appears under **Nearby** on the other, labelled MESH · 1 HOP and SIGNED.
With three phones where A and C can't reach each other, A's post reaches C through B (MESH · 2 HOPS).
Sign in on B with Internet on and its queue uploads A's post, credited to A if A's phone has ever signed in.
Details and device caveats: [NexaApp/README.md](NexaApp/README.md).

## Deploying

- **Container:** `docker build -f backend/Dockerfile -t nexa-api .` (from the repo root). Runs as a
  non-root user, serves the API and console on 8080, keeps uploads in `/data`, health-checks `/ready`.
- **Compose:** `docker-compose.yml` runs Postgres, Redis and the API (requires `JWT_SECRET` and
  `ADMIN_PASSWORD`). Put a TLS reverse proxy (Caddy, Traefik, Nginx, Dokploy) in front.
- Migrations run automatically on start (advisory-locked, safe with several instances).
- CI builds the image on every backend change (`.github/workflows/backend.yml`).

## Status

| Area | State | Notes |
|---|---|---|
| Mesh messaging (Nearby Connections, store-and-forward, dedupe) | ✅ from the original MVP, extended | signed posts, author names and places; **catch-up on connect** (posts written while alone now reach phones that arrive later); written, not yet compiled |
| Device signing + integrity checks | ✅ written; ✅ logic verified | Kotlin signature verified by the server; tampering detected |
| On-device Lens classifier | ✅ written; ✅ verified | matches the server on all 24 fixtures |
| Android app: feed, compose, post, explore/pulse, cases, alerts, profile, network, settings | ✅ written; ⏳ **not yet compiled** | first compile happens in CI / Codespaces |
| Android offline queue + background sync + cache | ✅ written; ⏳ not yet compiled | local database upgrade keeps existing mesh posts |
| Backend API (auth, social, civic, sync, media, transparency) | ✅ tested | 96/96 |
| Console and portal on a phone screen | ✅ checked at 390 px in a headless browser | |
| Industry portal (port 8081), data explorer, problem matching | ✅ tested; ✅ verified live and in a headless browser | |
| Live simulation + redesigned console (grouped navigation, no side rail) | ✅ tested; ✅ verified live and in a headless browser | |
| Accounts: tags, replies, surveys, progress reports, Supreme briefs, response audit | ✅ tested; ✅ verified live | with and without a language model |
| Android: surveys, account types, account/AI labels on posts | ✅ written, syntax-checked | compiled by the APK Action |
| Simulator (one problem, full-scale city) + command center | ✅ tested; ✅ verified live | city scale: 25k posts, 1.3k reports, full cycle in ~30 s |
| One-command launch and verification (`./nexa.sh`) | ✅ verified | 50+ live checks; also runs in CI (`full-system` job) |
| LLM brain for all three levels (any provider or your own model) | ✅ tested (8 provider tests); ✅ verified with the stand-in in three shapes at once | not yet run against a real provider |
| Case workflow, feedback, reopening | ✅ tested | |
| Opinion Pulse, peaks, responsiveness | ✅ tested | verified on seeded data (z = 13.2 flooding spike) |
| Agent Connect API + webhooks, three levels | ✅ tested | Supreme · Industry · Organisation |
| Industry algorithms + Supreme sweep | ✅ tested | ported from the enterprise agent system |
| Supreme adapter + Industry adapter + reference org agent | ✅ verified live | full 9-step loop, see `agents/README.md` |
| Admin + Supreme console (incl. Industries, AI apps by level), organisation panel | ✅ verified in a headless browser | no console errors |
| Codespaces | ✅ verified in a real Codespace | no dev container; `./nexa.sh` sets up and checks everything |
| Docker image | ✅ layout verified in production mode | `docker build` itself not run (no Docker where written) |
| GitHub Actions | ✅ written, YAML-validated | first run pending |
| Push notifications (FCM) | ⬜ next | alerts are in-app today |
| Maps for cases and peaks | ⬜ next | coordinates are stored |
| Direct messages | ⬜ next | will stay out of every AI pipeline |
| Play-Services-free mesh (raw BLE / Wi-Fi Aware) | ⬜ later | same interfaces as today's Nearby transport |
| Multi-language Lens (Tamil, Hindi, …) | ⬜ later | lexicon is data-driven |

**Immediate next steps**
1. Push, let **Android APK** run, and fix whatever the first real compile reports.
2. Install on two or three phones and run the manual mesh test above.
3. Drop the AI ZIPs into `agents/supreme/`, `agents/industry/` and `agents/org-agent/` and connect them (agents/README.md).
4. Create an Industry app for each industry you want covered (admin console → AI apps).

## Principles

- Every opinion counts **once**: distinct people, not engagement.
- Not everything important goes viral; the system surfaces what's being ignored.
- A post is not a report until its author says so.
- Private messages never enter AI pipelines.
- AI recommends; people approve; the system executes and records who decided.
- Nothing simulated is ever shown as real.
