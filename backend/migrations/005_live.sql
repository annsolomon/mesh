-- NEXA v5 — live simulation runs
ALTER TABLE sim_runs DROP CONSTRAINT sim_runs_kind_check;
ALTER TABLE sim_runs ADD CONSTRAINT sim_runs_kind_check CHECK (kind IN ('LOAD','SCENARIO','LIVE'));
