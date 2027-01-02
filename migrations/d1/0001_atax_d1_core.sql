-- ATAX Cloudflare D1 Hot Execution State Schema (SQLite)
-- Architecture: Dual-Database Split
--   1. Supabase: Auth, Vault/owner policy, low-volume canonical metadata, and Hydra's own DB.
--   2. Cloudflare D1 (this schema): High-frequency "busy work" / hot state ($0 egress):
--      workflow runs, dispatches, outbox events, remote worker heartbeats, and ephemeral leases.
--   3. Hydra (separate storage layer): Big persistent assets (workflows, capability packages, blobs).
--      Hydra does NOT sit between ATAX and D1/Supabase.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL DEFAULT '',
  workflow_kind TEXT NOT NULL DEFAULT 'temporary',
  workflow_revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'admitted',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  step_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT,
  failure_json TEXT,
  output_summary_json TEXT,
  asset_uri TEXT,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_started ON workflow_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_expires ON workflow_runs(expires_at);

CREATE TABLE IF NOT EXISTS workflow_dispatches (
  dispatch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  target_class TEXT NOT NULL DEFAULT 'cloud_remote',
  target_worker_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  payload_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_workflow_dispatches_run ON workflow_dispatches(run_id, status);
CREATE INDEX IF NOT EXISTS idx_workflow_dispatches_worker ON workflow_dispatches(target_worker_id, status);

CREATE TABLE IF NOT EXISTS workflow_outbox_events (
  event_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  dispatch_id TEXT,
  node_id TEXT,
  target_class TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_outbox_run ON workflow_outbox_events(run_id, created_at);

CREATE TABLE IF NOT EXISTS remote_workers (
  worker_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'linux',
  status TEXT NOT NULL DEFAULT 'offline',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  last_heartbeat_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_remote_workers_status ON remote_workers(status, last_heartbeat_at DESC);

CREATE TABLE IF NOT EXISTS ephemeral_leases (
  lease_key TEXT PRIMARY KEY,
  holder_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ephemeral_leases_expires ON ephemeral_leases(expires_at);
