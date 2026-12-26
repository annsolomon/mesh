-- NEXA v3 — simulation and scale
-- Simulated data is tagged with the run that created it, so it can be shown, measured and removed cleanly.

CREATE TABLE sim_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('LOAD','SCENARIO')),
  label       text NOT NULL DEFAULT '',
  params      jsonb NOT NULL DEFAULT '{}'::jsonb,
  stats       jsonb NOT NULL DEFAULT '{}'::jsonb,
  trace       jsonb NOT NULL DEFAULT '[]'::jsonb,
  status      text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','DONE','FAILED')),
  error       text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

ALTER TABLE users    ADD COLUMN sim_run_id uuid REFERENCES sim_runs(id) ON DELETE SET NULL;
ALTER TABLE entities ADD COLUMN sim_run_id uuid REFERENCES sim_runs(id) ON DELETE SET NULL;
ALTER TABLE posts    ADD COLUMN sim_run_id uuid REFERENCES sim_runs(id) ON DELETE SET NULL;
ALTER TABLE signals  ADD COLUMN sim_run_id uuid REFERENCES sim_runs(id) ON DELETE SET NULL;
ALTER TABLE cases    ADD COLUMN sim_run_id uuid REFERENCES sim_runs(id) ON DELETE SET NULL;
CREATE INDEX users_sim_idx ON users (sim_run_id) WHERE sim_run_id IS NOT NULL;
CREATE INDEX entities_sim_idx ON entities (sim_run_id) WHERE sim_run_id IS NOT NULL;
CREATE INDEX posts_sim_idx ON posts (sim_run_id) WHERE sim_run_id IS NOT NULL;
CREATE INDEX signals_sim_idx ON signals (sim_run_id) WHERE sim_run_id IS NOT NULL;
CREATE INDEX cases_sim_idx ON cases (sim_run_id) WHERE sim_run_id IS NOT NULL;

-- found by the full-scale simulation: these lookups were sequential scans
CREATE INDEX likes_post_idx ON likes (post_id);
CREATE INDEX follows_followee_idx ON follows (followee_id);
CREATE INDEX signals_reporter_idx ON signals (reporter_id);
CREATE INDEX posts_created_all_idx ON posts (created_at);
CREATE INDEX cases_created_idx ON cases (created_at);
CREATE INDEX recommendations_case_idx ON recommendations (case_id, status);
