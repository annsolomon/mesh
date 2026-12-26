#!/usr/bin/env bash
# NEXA — one command to set up, launch and verify everything.
#
#   ./nexa.sh                 test, launch the API + console + all three AI levels, verify every surface, keep running
#   ./nexa.sh --ci            same, then stop everything and exit with the result (for CI)
#   ./nexa.sh --scale city    full-scale simulation size: small (default) | city | metro | region
#   ./nexa.sh --no-sim        skip the full-scale simulation
#   ./nexa.sh --fresh         remove simulated data and reload the demo data first
#   ./nexa.sh --llm           give the AI levels a language model (hosted, local or your own; agents/llm-brain/.env)
#   ./nexa.sh --llm-mock      same wiring with a free stand-in model (tests every model path without a key)
#   ./nexa.sh --apk           also build the Android APK (downloads the Android SDK the first time)
#   ./nexa.sh --port 8090     serve on another port
#
# Needs Node 20+ and PostgreSQL. If Postgres isn't reachable and Docker is available, it starts
# the dev containers (docker-compose.dev.yml). No API keys are needed: NEXA issues the AI credentials
# itself, and the built-in engines need no model. --llm reads agents/llm-brain/.env: any provider
# (OpenAI-compatible, Anthropic, Gemini, Azure, Ollama …) or your own trained model (LLM_PROVIDER=custom).
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
RUN="$ROOT/.run"
mkdir -p "$RUN"

CI=0; SCALE=small; SIM=1; FRESH=0; APK=0; LLM=0; MOCK=0; PORT="${PORT:-8080}"
while [ $# -gt 0 ]; do
  case "$1" in
    --ci) CI=1 ;;
    --scale) SCALE="$2"; shift ;;
    --no-sim) SIM=0 ;;
    --fresh) FRESH=1 ;;
    --apk) APK=1 ;;
    --llm) LLM=1 ;;
    --llm-mock) LLM=1; MOCK=1 ;;
    --port) PORT="$2"; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "unknown option $1 (see --help)"; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; D=$'\e[2m'; X=$'\e[0m'; else B=; G=; R=; Y=; D=; X=; fi
STEP=0
step() { STEP=$((STEP + 1)); echo ""; echo "${B}${STEP}. $1${X}"; }
ok() { echo "   ${G}✓${X} $1"; }
warn() { echo "   ${Y}!${X} $1"; }
fail() { echo "   ${R}✗ $1${X}"; STATUS=1; }
die() { echo "   ${R}✗ $1${X}"; cleanup; exit 1; }
STATUS=0
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  # the agents runner forwards the signal to its children; give them a moment
  sleep 1
}
trap 'echo ""; echo "Stopping…"; cleanup; exit 130' INT TERM

export DATABASE_URL="${DATABASE_URL:-postgres://nexa:nexa@localhost:5432/nexa}"
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-${DATABASE_URL%/*}/nexa_test}"
export NEXA_BASE_URL="http://localhost:$PORT"
export PORT

step "Checking tools"
command -v node >/dev/null || die "Node.js 20+ is required (https://nodejs.org)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 20+ is required (found $(node -v))"
ok "node $(node -v)"
if [ ! -d backend/node_modules ]; then
  (cd backend && npm ci --silent) >"$RUN/npm.log" 2>&1 || die "npm ci failed — see .run/npm.log"
fi
ok "backend dependencies"

if [ "$LLM" = 1 ]; then
  export NEXA_LLM=1
  if [ "$MOCK" = 1 ]; then
    # three different model shapes at once, all answered by the free stand-in on :9199:
    #   organisation → a self-trained model (custom request/response)
    #   industry     → an OpenAI-compatible server (vLLM preset)
    #   supreme      → Gemini's native API
    export NEXA_LLM_MOCK=1
    export ORG_LLM_PROVIDER=custom ORG_LLM_URL=http://127.0.0.1:9199/generate ORG_LLM_API_KEY=mock \
      ORG_LLM_AUTH_HEADER=X-Model-Key ORG_LLM_AUTH_PREFIX= ORG_LLM_RESPONSE_PATH=0.generated_text \
      ORG_LLM_REQUEST_TEMPLATE='{"inputs":"{{prompt}}","system":"{{system}}","parameters":{"max_new_tokens":"{{max_tokens}}","temperature":"{{temperature}}"}}'
    export INDUSTRY_LLM_PROVIDER=vllm INDUSTRY_LLM_BASE_URL=http://127.0.0.1:9199/v1 INDUSTRY_LLM_API_KEY=mock INDUSTRY_LLM_MODEL=mock-industry
    export SUPREME_LLM_PROVIDER=gemini SUPREME_LLM_BASE_URL=http://127.0.0.1:9199/v1beta SUPREME_LLM_API_KEY=mock SUPREME_LLM_MODEL=mock-supreme
    ok "language model: free stand-in (mock) — own-model, OpenAI-compatible and Gemini paths, no key, no cost"
  else
    if ! (cd agents/llm-brain && node -e "
      import('./providers.mjs').then(async ({ configFor }) => {
        const { loadEnv } = await import('../sdk/nexa-client.mjs');
        await loadEnv('.env');
        let ready = 0;
        for (const l of ['org', 'industry', 'supreme']) {
          const c = configFor(l);
          console.log('   ' + (c.ready ? '✓' : '✗') + ' ' + l + ': ' + (c.provider ?? 'none') + (c.model ? ' / ' + c.model : '') + (c.ready ? '' : ' — ' + c.problem));
          if (c.ready) ready++;
        }
        process.exit(ready ? 0 : 1);
      });"); then
      die "--llm needs a model: cp agents/llm-brain/.env.example agents/llm-brain/.env and fill in one provider (or use --llm-mock)"
    fi
    ok "model configuration read (levels without a ready model use the built-in rules)"
  fi
fi

step "Database"
if ! (cd backend && node scripts/ensure-db.mjs "$DATABASE_URL" "$TEST_DATABASE_URL") >"$RUN/db.log" 2>&1; then
  if command -v docker >/dev/null 2>&1; then
    warn "Postgres not reachable — starting the dev containers"
    docker compose -f docker-compose.dev.yml up -d --wait >"$RUN/docker.log" 2>&1 || die "docker compose failed — see .run/docker.log"
    for i in $(seq 1 20); do (cd backend && node scripts/ensure-db.mjs "$DATABASE_URL" "$TEST_DATABASE_URL") >"$RUN/db.log" 2>&1 && break; sleep 2; done
  fi
  (cd backend && node scripts/ensure-db.mjs "$DATABASE_URL" "$TEST_DATABASE_URL") >"$RUN/db.log" 2>&1 \
    || die "cannot reach Postgres at $DATABASE_URL — start it, or set DATABASE_URL ($(tail -1 "$RUN/db.log"))"
fi
cat "$RUN/db.log" | sed 's/^/   /'
ok "Postgres at ${DATABASE_URL%%\?*}"
if [ -n "${REDIS_URL:-}" ]; then ok "Redis at $REDIS_URL"; else
  if (exec 3<>/dev/tcp/127.0.0.1/6379) 2>/dev/null; then export REDIS_URL=redis://localhost:6379; ok "Redis at $REDIS_URL"; else warn "no Redis — rate limits stay in memory (fine for development)"; fi
fi

step "Static checks"
(cd backend && npm run -s lint) >"$RUN/lint.log" 2>&1 && ok "$(tail -1 "$RUN/lint.log")" || fail "lint — see .run/lint.log"
(cd backend && npm run -s lexicon:check) >"$RUN/lexicon.log" 2>&1 && ok "phone and server classifier in sync" || fail "lexicon out of sync — see .run/lexicon.log"

step "Automated tests"
if (cd backend && npm test) >"$RUN/test.log" 2>&1; then
  # Node 20 prints "# pass N" (tap); Node 23+ prints "ℹ pass N" (spec)
  PASSED=$(grep -E '^(# |ℹ )pass [0-9]+' "$RUN/test.log" | tail -1 | grep -oE '[0-9]+$')
  FAILED=$(grep -E '^(# |ℹ )fail [0-9]+' "$RUN/test.log" | tail -1 | grep -oE '[0-9]+$')
  ok "${PASSED:-?} passed, ${FAILED:-?} failed"
else
  fail "tests failed — see .run/test.log"; grep -E '^ *(not ok|✖)' "$RUN/test.log" | head -10 | sed 's/^/     /'
fi

step "Data"
(cd backend && node src/db/migrate.js) >"$RUN/migrate.log" 2>&1 && ok "schema up to date" || die "migration failed — see .run/migrate.log"
if [ "$FRESH" = 1 ]; then
  (cd backend && node scripts/sim.mjs clear) >"$RUN/sim-clear.log" 2>&1 && ok "simulated data removed" || warn "could not clear simulated data"
  (cd backend && node scripts/seed.js --reset) >"$RUN/seed.log" 2>&1 && ok "demo data reloaded" || die "seed failed — see .run/seed.log"
elif ! (cd backend && node -e "import('./src/db/pool.js').then(async ({one,pool})=>{const r=await one(\"SELECT count(*)::int AS n FROM users WHERE is_demo\");await pool.end();process.exit(r.n?0:1)})") 2>/dev/null; then
  (cd backend && node scripts/seed.js --reset) >"$RUN/seed.log" 2>&1 && ok "demo data loaded" || die "seed failed — see .run/seed.log"
else
  ok "demo data present (use --fresh to reload)"
fi

step "Launching"
if (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null; then die "port $PORT is busy — stop what is using it or pass --port"; fi
AGENT_PORTS="8081 8787 8788 8789"
[ "$LLM" = 1 ] && AGENT_PORTS="$AGENT_PORTS 9100"
[ "$MOCK" = 1 ] && AGENT_PORTS="$AGENT_PORTS 9199"
for p in $AGENT_PORTS; do
  if (exec 3<>/dev/tcp/127.0.0.1/"$p") 2>/dev/null; then die "agent port $p is busy — is another NEXA running? (stop it first)"; fi
done
(cd backend && exec node src/server.js) >"$RUN/server.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 40); do curl -fs "http://localhost:$PORT/ready" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fs "http://localhost:$PORT/health" >/dev/null 2>&1 || die "the API did not start — see .run/server.log"
ok "API and console on http://localhost:$PORT"
curl -fs "http://localhost:8081/industry/" >/dev/null 2>&1 && ok "Industry portal on http://localhost:8081" || warn "Industry portal did not start on 8081 (see .run/server.log)"
if [ -n "${CODESPACE_NAME:-}" ] && command -v gh >/dev/null 2>&1; then
  gh codespace ports visibility "$PORT:public" "8081:public" -c "$CODESPACE_NAME" >/dev/null 2>&1 && ok "ports $PORT and 8081 are public (the phone can reach them)" \
    || warn "could not make the ports public — Ports tab → right-click $PORT and 8081 → Port Visibility → Public"
fi
(cd backend && node ../agents/demo/setup.mjs "http://localhost:$PORT") >"$RUN/agents-setup.log" 2>&1 || die "could not create the AI apps — see .run/agents-setup.log"
(cd agents && exec node run-all.mjs) >"$RUN/agents.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do
  up=0; for p in 8787 8788 8789; do curl -fs "http://127.0.0.1:$p/health" >/dev/null 2>&1 && up=$((up + 1)); done
  [ "$up" = 3 ] && break; sleep 0.5
done
[ "$up" = 3 ] && ok "Supreme (8788), Industry (8789) and organisation agent (8787) connected" || fail "only $up of 3 agents started — see .run/agents.log"
if [ "$LLM" = 1 ]; then
  BRAIN=$(curl -fs http://127.0.0.1:9100/health 2>/dev/null)
  if [ -n "$BRAIN" ]; then ok "LLM brain on 9100: $(node -e "const h=JSON.parse(process.argv[1]);console.log(Object.entries(h.levels).map(([l,d])=>l+' → '+(d.provider??'none')+(d.ready?'':' (not ready)')).join(', '))" "$BRAIN")"
  else fail "the LLM brain did not start — see .run/agents.log"; fi
fi

step "Verifying every surface"
VERIFY_ARGS=(--base "http://localhost:$PORT" --scale "$SCALE")
[ "$SIM" = 0 ] && VERIFY_ARGS+=(--no-load)
(cd backend && node scripts/verify.mjs "${VERIFY_ARGS[@]}") || STATUS=1

if [ "$APK" = 1 ]; then
  step "Android APK"
  if bash scripts/android-sdk.sh >"$RUN/apk.log" 2>&1; then ok "built NexaApp/dist/nexa-dev.apk"; else fail "APK build failed — see .run/apk.log"; fi
fi

BASE="http://localhost:$PORT"; PORTAL="http://localhost:8081"
if [ -n "${CODESPACE_NAME:-}" ]; then
  D="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  BASE="https://${CODESPACE_NAME}-${PORT}.${D}"; PORTAL="https://${CODESPACE_NAME}-8081.${D}"
fi
URL="$BASE/console/"
echo ""
if [ "$STATUS" = 0 ]; then echo "${G}${B}Everything checked out.${X}"; else echo "${R}${B}Something failed — details above and in .run/${X}"; fi
echo ""
echo "  Supreme console   $URL                 admin@nexa.local / nexa-admin-123"
echo "  Industry portal   $PORTAL/              ward_office · infra_ops · route_ops / nexa-demo-123"
echo "  App server        $BASE                 citizens: maya, tony, anna, rahul, arjun / nexa-demo-123"
echo "  Logs        .run/server.log  .run/agents.log  .run/verify-report.json"
if [ "$APK" = 0 ]; then echo "  ${D}Android APK: ./nexa.sh --apk, or the Android APK GitHub Action. The app talks to this server unchanged.${X}"; fi

if [ "$CI" = 1 ]; then cleanup; exit "$STATUS"; fi
echo ""
echo "Running. Press Ctrl+C to stop."
wait
