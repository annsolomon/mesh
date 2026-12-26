-- NEXA core schema v1
-- Raw SQL, applied by src/db/migrate.js inside a transaction.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── identity ──────────────────────────────────────────────────────────
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle         text NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9_]{3,20}$'),
  display_name   text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 50),
  email          text NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  role           text NOT NULL DEFAULT 'USER' CHECK (role IN ('USER','VERIFIED','ADMIN')),
  bio            text NOT NULL DEFAULT '' CHECK (length(bio) <= 160),
  entity_id      uuid,
  is_demo        boolean NOT NULL DEFAULT false,
  suspended_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id           text PRIMARY KEY,                 -- deviceId generated on the phone
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  public_key   text,                             -- base64 X.509 SPKI (ECDSA P-256)
  platform     text NOT NULL DEFAULT 'android',
  app_version  text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  device_id   text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── verified entities (organisations that can act on signals) ─────────
CREATE TABLE entities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  industry      text NOT NULL CHECK (industry IN ('INFRASTRUCTURE','TRANSPORT','TOURISM','ENVIRONMENT','SAFETY','EDUCATION','COMMERCE','HEALTH','GOVERNANCE')),
  kind          text NOT NULL DEFAULT 'ORGANIZATION',
  description   text NOT NULL DEFAULT '',
  service_area  text NOT NULL DEFAULT '',
  website       text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','REJECTED','SUSPENDED')),
  owner_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  review_note   text NOT NULL DEFAULT '',
  is_demo       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  verified_at   timestamptz
);
ALTER TABLE users ADD CONSTRAINT users_entity_fk FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL;

-- ── social ────────────────────────────────────────────────────────────
CREATE TABLE posts (
  id               uuid PRIMARY KEY,               -- client generated (same id travels over the mesh)
  seq              bigserial UNIQUE,               -- sync cursor
  author_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  author_device_id text,
  author_label     text NOT NULL DEFAULT '',       -- display name carried over the mesh for unclaimed devices
  content          text NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
  visibility       text NOT NULL DEFAULT 'PUBLIC' CHECK (visibility IN ('PUBLIC','FOLLOWERS')),
  reply_to         uuid REFERENCES posts(id) ON DELETE SET NULL,
  repost_of        uuid REFERENCES posts(id) ON DELETE SET NULL,
  media_url        text,
  place            text,
  lat              double precision,
  lng              double precision,
  via_mesh         boolean NOT NULL DEFAULT false,
  hop_count        int NOT NULL DEFAULT 0,
  relayed_by       text,                            -- device that uploaded it (internet gateway)
  signature        text,
  signature_state  text NOT NULL DEFAULT 'UNSIGNED' CHECK (signature_state IN ('UNSIGNED','VALID','INVALID','UNKNOWN_KEY')),
  topic            text NOT NULL DEFAULT 'GENERAL',
  intent           text NOT NULL DEFAULT 'OBSERVATION',
  severity         text NOT NULL DEFAULT 'LOW',
  sentiment        real NOT NULL DEFAULT 0,
  signal_suggested boolean NOT NULL DEFAULT false,
  is_demo          boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),  -- author's clock (clamped server side)
  received_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE INDEX posts_created_idx ON posts (created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX posts_author_idx ON posts (author_id, created_at DESC);
CREATE INDEX posts_reply_idx ON posts (reply_to);
CREATE INDEX posts_topic_idx ON posts (topic, created_at DESC);

CREATE TABLE likes     (user_id uuid REFERENCES users(id) ON DELETE CASCADE, post_id uuid REFERENCES posts(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, post_id));
CREATE TABLE bookmarks (user_id uuid REFERENCES users(id) ON DELETE CASCADE, post_id uuid REFERENCES posts(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, post_id));
CREATE TABLE follows   (follower_id uuid REFERENCES users(id) ON DELETE CASCADE, followee_id uuid REFERENCES users(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (follower_id, followee_id), CHECK (follower_id <> followee_id));
CREATE TABLE blocks    (blocker_id uuid REFERENCES users(id) ON DELETE CASCADE, blocked_id uuid REFERENCES users(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (blocker_id, blocked_id));

-- ── civic loop: signal → case → entity → response → action → outcome → feedback
CREATE TABLE cases (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_no              bigserial UNIQUE,
  title                text NOT NULL,
  category             text NOT NULL,
  severity             text NOT NULL DEFAULT 'MODERATE' CHECK (severity IN ('LOW','MODERATE','HIGH','CRITICAL')),
  confidence           text NOT NULL DEFAULT 'LOW' CHECK (confidence IN ('LOW','MEDIUM','HIGH')),
  status               text NOT NULL DEFAULT 'DETECTED',
  place                text NOT NULL DEFAULT '',
  lat                  double precision,
  lng                  double precision,
  independent_reports  int NOT NULL DEFAULT 0,
  entity_id            uuid REFERENCES entities(id) ON DELETE SET NULL,
  version              int NOT NULL DEFAULT 1,
  is_demo              boolean NOT NULL DEFAULT false,
  first_response_at    timestamptz,
  resolved_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cases_status_idx ON cases (status, updated_at DESC);
CREATE INDEX cases_entity_idx ON cases (entity_id, updated_at DESC);

CREATE TABLE signals (
  id           uuid PRIMARY KEY,
  post_id      uuid REFERENCES posts(id) ON DELETE SET NULL,
  reporter_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  reporter_device_id text,
  case_id      uuid REFERENCES cases(id) ON DELETE SET NULL,
  category     text NOT NULL,
  severity     text NOT NULL DEFAULT 'MODERATE' CHECK (severity IN ('LOW','MODERATE','HIGH','CRITICAL')),
  title        text NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  summary      text NOT NULL DEFAULT '',
  place        text NOT NULL DEFAULT '',
  lat          double precision,
  lng          double precision,
  visibility   text NOT NULL DEFAULT 'PUBLIC' CHECK (visibility IN ('PUBLIC','RESTRICTED')),
  is_demo      boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signals_case_idx ON signals (case_id);
CREATE INDEX signals_created_idx ON signals (category, created_at DESC);

CREATE TABLE case_events (
  id          bigserial PRIMARY KEY,
  case_id     uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('CREATED','REPORT_ADDED','STATUS','ROUTED','RESPONSE','ACTION','OUTCOME','FEEDBACK','AI_ANALYSIS','NOTE','REOPEN_SUGGESTED')),
  actor_type  text NOT NULL CHECK (actor_type IN ('USER','ADMIN','ENTITY','AGENT','SUPREME','SYSTEM')),
  actor_id    text,
  actor_label text NOT NULL DEFAULT '',
  message     text NOT NULL DEFAULT '',
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  public      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX case_events_case_idx ON case_events (case_id, id);

CREATE TABLE feedback (
  case_id     uuid REFERENCES cases(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,
  verdict     text NOT NULL CHECK (verdict IN ('YES','PARTIAL','NO','UNSURE')),
  comment     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, user_id)
);

-- ── agent connect (external agentic AI, Graph-API style) ──────────────
CREATE TABLE agent_apps (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL CHECK (kind IN ('AGENT','SUPREME')),
  entity_id           uuid REFERENCES entities(id) ON DELETE CASCADE,
  owner_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                text NOT NULL,
  client_id           text NOT NULL UNIQUE,
  client_secret_hash  text NOT NULL,
  scopes              text[] NOT NULL,
  webhook_url         text,
  webhook_secret      text,
  webhook_events      text[] NOT NULL DEFAULT '{}',
  query_url           text,                -- optional: console "Ask" is forwarded here
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','REVOKED')),
  last_seen_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'AGENT' AND entity_id IS NOT NULL) OR kind = 'SUPREME')
);

CREATE TABLE agent_tokens (
  token_hash  text PRIMARY KEY,
  app_id      uuid NOT NULL REFERENCES agent_apps(id) ON DELETE CASCADE,
  scopes      text[] NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE recommendations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id      uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  app_id       uuid REFERENCES agent_apps(id) ON DELETE SET NULL,
  source       text NOT NULL CHECK (source IN ('AGENT','SUPREME','SYSTEM')),
  kind         text NOT NULL CHECK (kind IN ('RESPONSE','STATUS_CHANGE','ROUTE','ACTION','REOPEN','NOTE')),
  summary      text NOT NULL,
  reason       text NOT NULL DEFAULT '',
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence     jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence   text NOT NULL DEFAULT 'MEDIUM' CHECK (confidence IN ('LOW','MEDIUM','HIGH')),
  risk         text NOT NULL DEFAULT 'MEDIUM' CHECK (risk IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  decided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  decision_note text NOT NULL DEFAULT '',
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recommendations_status_idx ON recommendations (status, created_at DESC);

-- transactional outbox for webhooks
CREATE TABLE webhook_deliveries (
  id              bigserial PRIMARY KEY,
  app_id          uuid NOT NULL REFERENCES agent_apps(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL DEFAULT gen_random_uuid(),
  event           text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DELIVERED','DEAD')),
  attempts        int NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_pending_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'PENDING';

-- ── notifications, idempotency, audit ─────────────────────────────────
CREATE TABLE notifications (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL DEFAULT '',
  ref         text,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);

CREATE TABLE idempotency_keys (
  key         text NOT NULL,
  scope       text NOT NULL,
  status      int NOT NULL,
  response    jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor_type  text NOT NULL,
  actor_id    text,
  action      text NOT NULL,
  target      text,
  meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- audit log is append-only from the application's point of view
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
