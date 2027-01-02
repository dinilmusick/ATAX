-- ATAX Cloudflare D1 Core State Schema (SQLite)
-- Zero direct R2 usage: large capability artifacts, workflow payloads, and blobs
-- are stored exclusively via ATAX Hydra (Hydrive) and referenced by `hydra_ref`.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS mcp_runtime_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'owner',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS provider_vault_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  alias TEXT NOT NULL,
  account_id TEXT,
  token TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(provider, alias)
);
CREATE INDEX IF NOT EXISTS idx_vault_provider_enabled ON provider_vault_accounts(provider, enabled);

CREATE TABLE IF NOT EXISTS hydra_payload_refs (
  ref_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL,
  logical_path TEXT NOT NULL,
  asset_id TEXT,
  content_type TEXT NOT NULL DEFAULT 'application/json',
  byte_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  owner_subject TEXT NOT NULL DEFAULT 'atax-operator',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(drive_id, logical_path)
);
CREATE INDEX IF NOT EXISTS idx_hydra_refs_drive_path ON hydra_payload_refs(drive_id, logical_path);

CREATE TABLE IF NOT EXISTS skills (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content TEXT,
  hydra_ref TEXT REFERENCES hydra_payload_refs(ref_id) ON DELETE SET NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_skills_active ON skills(active, slug);

CREATE TABLE IF NOT EXISTS working_brains (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope_key TEXT UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  domain_tags_json TEXT NOT NULL DEFAULT '[]',
  focus_json TEXT NOT NULL DEFAULT '{}',
  hydra_ref TEXT REFERENCES hydra_payload_refs(ref_id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS workflow_definitions (
  workflow_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'temporary',
  revision INTEGER NOT NULL DEFAULT 1,
  definition_json TEXT,
  hydra_ref TEXT REFERENCES hydra_payload_refs(ref_id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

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
  hydra_ref TEXT REFERENCES hydra_payload_refs(ref_id) ON DELETE SET NULL,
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
  hydra_ref TEXT REFERENCES hydra_payload_refs(ref_id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_workflow_dispatches_run ON workflow_dispatches(run_id, status);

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

CREATE TABLE IF NOT EXISTS capability_artifacts (
  artifact_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'stock',
  provider TEXT NOT NULL DEFAULT 'hydra',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  hydra_ref TEXT NOT NULL REFERENCES hydra_payload_refs(ref_id) ON DELETE RESTRICT,
  sha256 TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_capability_artifacts_cat ON capability_artifacts(category, slug);
