-- NEXA v2 — three AI levels
--   SUPREME   system-wide: sweeps every record the AI is allowed to see
--   INDUSTRY  one industry, across every organisation in it + platform-wide aggregate algorithms
--   AGENT     one verified organisation (unchanged)

-- ── agent_apps: a level-bound industry ─────────────────────────────────
ALTER TABLE agent_apps ADD COLUMN industry text
  CHECK (industry IN ('INFRASTRUCTURE','TRANSPORT','TOURISM','ENVIRONMENT','SAFETY','EDUCATION','COMMERCE','HEALTH','GOVERNANCE'));

ALTER TABLE agent_apps DROP CONSTRAINT agent_apps_kind_check;
ALTER TABLE agent_apps ADD CONSTRAINT agent_apps_kind_check CHECK (kind IN ('AGENT','INDUSTRY','SUPREME'));

ALTER TABLE agent_apps DROP CONSTRAINT agent_apps_check;
ALTER TABLE agent_apps ADD CONSTRAINT agent_apps_level_check CHECK (
  (kind = 'AGENT'    AND entity_id IS NOT NULL AND industry IS NULL)
  OR (kind = 'INDUSTRY' AND entity_id IS NULL     AND industry IS NOT NULL)
  OR (kind = 'SUPREME'  AND industry IS NULL)
);

-- ── who can author timeline entries and recommendations ────────────────
ALTER TABLE recommendations DROP CONSTRAINT recommendations_source_check;
ALTER TABLE recommendations ADD CONSTRAINT recommendations_source_check CHECK (source IN ('AGENT','INDUSTRY','SUPREME','SYSTEM'));

ALTER TABLE case_events DROP CONSTRAINT case_events_actor_type_check;
ALTER TABLE case_events ADD CONSTRAINT case_events_actor_type_check
  CHECK (actor_type IN ('USER','ADMIN','ENTITY','AGENT','INDUSTRY','SUPREME','SYSTEM'));

-- ── Supreme sweep: per-app progress through every resource ─────────────
CREATE TABLE agent_sweep_state (
  app_id        uuid NOT NULL REFERENCES agent_apps(id) ON DELETE CASCADE,
  resource      text NOT NULL,
  cursor        text NOT NULL DEFAULT '',
  records       bigint NOT NULL DEFAULT 0,      -- rows read in the current pass
  passes        int NOT NULL DEFAULT 0,         -- completed full passes
  completed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, resource)
);

-- keyset indexes used by the sweep and the industry engine
CREATE INDEX cases_category_idx ON cases (category, updated_at DESC);
CREATE INDEX cases_keyset_idx ON cases (created_at, id);
CREATE INDEX signals_keyset_idx ON signals (created_at, id);
CREATE INDEX recommendations_keyset_idx ON recommendations (created_at, id);
CREATE INDEX users_keyset_idx ON users (created_at, id);
CREATE INDEX entities_keyset_idx ON entities (created_at, id);

-- Supreme apps created with the full v1 scope set get the new v2 Supreme scopes.
-- Apps an admin deliberately narrowed keep exactly what they had.
UPDATE agent_apps SET scopes = scopes || ARRAY['intelligence:read','sweep:read']
WHERE kind = 'SUPREME'
  AND scopes @> ARRAY['cases:read','signals:read','insights:read','analysis:write','recommendations:write',
                      'webhooks:manage','posts:read','entities:read','system:read','audit:read'];
