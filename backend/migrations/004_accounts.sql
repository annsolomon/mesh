-- NEXA v4 — every verified account gets an Industry AI; Supreme tracks, reports and audits.
--   · account types: companies, NGOs, government offices, public representatives (local leaders)
--   · @tags on posts reach the tagged account; its AI drafts the reply
--   · surveys an account runs (one answer per person)
--   · progress reports from each account to Supreme, with server-computed numbers
--   · Supreme briefs back to each account, and an audit of every public response

-- ── accounts ──────────────────────────────────────────────────────────
UPDATE entities SET kind = 'ORGANIZATION' WHERE kind NOT IN ('COMPANY','NGO','GOVERNMENT','REPRESENTATIVE','ORGANIZATION');
ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN ('COMPANY','NGO','GOVERNMENT','REPRESENTATIVE','ORGANIZATION'));
ALTER TABLE entities ADD COLUMN handle text CHECK (handle ~ '^[a-z0-9_]{3,20}$');
ALTER TABLE entities ADD COLUMN ai_autopublish boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX entities_handle_idx ON entities (handle);

-- every account gets a tag handle; never the same as a person's handle
CREATE FUNCTION nexa_entity_handle(p_name text, p_id uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE base text; cand text; n int := 1;
BEGIN
  base := left(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '', 'g'), 17);
  IF length(base) < 3 THEN base := base || 'org'; END IF;
  cand := base;
  WHILE EXISTS (SELECT 1 FROM entities WHERE handle = cand AND id <> p_id) OR EXISTS (SELECT 1 FROM users WHERE handle = cand) LOOP
    n := n + 1;
    cand := base || n;
  END LOOP;
  RETURN cand;
END $$;

CREATE FUNCTION nexa_entity_handle_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.handle IS NULL THEN NEW.handle := nexa_entity_handle(NEW.name, NEW.id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entities_handle BEFORE INSERT ON entities FOR EACH ROW EXECUTE FUNCTION nexa_entity_handle_trigger();

DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT id, name FROM entities WHERE handle IS NULL ORDER BY created_at LOOP
    UPDATE entities SET handle = nexa_entity_handle(r.name, r.id) WHERE id = r.id;
  END LOOP;
END $$;
ALTER TABLE entities ALTER COLUMN handle SET NOT NULL;

-- ── posts written as an account, and tags ────────────────────────────
ALTER TABLE posts ADD COLUMN entity_id uuid REFERENCES entities(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN ai_drafted boolean NOT NULL DEFAULT false;

CREATE TABLE post_mentions (
  post_id      uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  entity_id    uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  answered_at  timestamptz,
  answer_id    uuid REFERENCES posts(id) ON DELETE SET NULL,
  PRIMARY KEY (post_id, entity_id)
);
CREATE INDEX post_mentions_entity_idx ON post_mentions (entity_id, created_at DESC);

-- ── surveys ───────────────────────────────────────────────────────────
CREATE TABLE surveys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id    uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  questions    jsonb NOT NULL,                       -- [{id, type: CHOICE|RATING|TEXT, text, options?}]
  audience     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {caseId?, place?} ; empty = everyone
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  source       text NOT NULL DEFAULT 'ENTITY' CHECK (source IN ('ENTITY','AGENT','SYSTEM')),
  closes_at    timestamptz,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sim_run_id   uuid REFERENCES sim_runs(id) ON DELETE SET NULL
);
CREATE INDEX surveys_entity_idx ON surveys (entity_id, created_at DESC);
CREATE INDEX surveys_open_idx ON surveys (status, created_at DESC);

CREATE TABLE survey_responses (
  survey_id    uuid NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answers      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (survey_id, user_id)                   -- one answer per person
);

-- ── recommendations that are not about a case ─────────────────────────
ALTER TABLE recommendations ALTER COLUMN case_id DROP NOT NULL;
ALTER TABLE recommendations ADD COLUMN entity_id uuid REFERENCES entities(id) ON DELETE CASCADE;
ALTER TABLE recommendations ADD COLUMN post_id uuid REFERENCES posts(id) ON DELETE CASCADE;
ALTER TABLE recommendations DROP CONSTRAINT recommendations_kind_check;
ALTER TABLE recommendations ADD CONSTRAINT recommendations_kind_check
  CHECK (kind IN ('RESPONSE','STATUS_CHANGE','ROUTE','ACTION','REOPEN','NOTE','REPLY','SURVEY'));
ALTER TABLE recommendations ADD CONSTRAINT recommendations_target_check CHECK (case_id IS NOT NULL OR entity_id IS NOT NULL);
CREATE INDEX recommendations_entity_idx ON recommendations (entity_id, status);

-- ── progress reports: account → Supreme ──────────────────────────────
CREATE TABLE progress_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  period_start  timestamptz NOT NULL,
  period_end    timestamptz NOT NULL,
  metrics       jsonb NOT NULL,                      -- computed by the server, never by the AI
  narrative     text NOT NULL DEFAULT '',
  source        text NOT NULL CHECK (source IN ('ENTITY','AGENT','SYSTEM')),
  app_id        uuid REFERENCES agent_apps(id) ON DELETE SET NULL,
  submitted_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  review        jsonb,
  review_source text CHECK (review_source IN ('SYSTEM','SUPREME')),
  reviewed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX progress_reports_entity_idx ON progress_reports (entity_id, created_at DESC);

-- ── Supreme briefs: Supreme → account ────────────────────────────────
CREATE TABLE supreme_briefs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  period_start  timestamptz NOT NULL,
  period_end    timestamptz NOT NULL,
  summary       text NOT NULL,
  content       jsonb NOT NULL,
  source        text NOT NULL CHECK (source IN ('SYSTEM','SUPREME')),
  app_id        uuid REFERENCES agent_apps(id) ON DELETE SET NULL,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX supreme_briefs_entity_idx ON supreme_briefs (entity_id, created_at DESC);

-- ── Supreme's audit of every public response ─────────────────────────
CREATE TABLE response_audits (
  id           bigserial PRIMARY KEY,
  entity_id    uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  case_id      uuid REFERENCES cases(id) ON DELETE CASCADE,
  post_id      uuid REFERENCES posts(id) ON DELETE CASCADE,
  check_name   text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('INFO','WARN','FAIL')),
  detail       text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  fingerprint  text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  cleared_at   timestamptz
);
CREATE INDEX response_audits_entity_idx ON response_audits (entity_id, cleared_at, created_at DESC);

-- account AIs get the new powers when they had the full set before
UPDATE agent_apps SET scopes = scopes || ARRAY['mentions:read','surveys:write','reports:write']
WHERE kind = 'AGENT' AND scopes @> ARRAY['cases:read','signals:read','insights:read','analysis:write','recommendations:write','webhooks:manage'];
UPDATE agent_apps SET scopes = scopes || ARRAY['reports:review','briefs:write','audits:read']
WHERE kind = 'SUPREME' AND scopes @> ARRAY['system:read','audit:read','sweep:read'];
