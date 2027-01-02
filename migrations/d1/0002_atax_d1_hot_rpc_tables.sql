-- ATAX Hot-State D1 Migration 0002: Full RPC & REST Parity Tables
-- Moves high-frequency context actions, retrieval cache, temporary workflows,
-- workflow runs, node dispatches, transactional outbox, and checkpoints
-- off Supabase onto Cloudflare D1 (atax-state on TODADJP, $0 egress).
-- Strictly excludes Auth, Vault, and Hydra metadata (Hydra uses its own D1).

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS atax_action_context_records (
  action_id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  client_id TEXT NOT NULL DEFAULT '',
  action_name TEXT NOT NULL,
  working_brain_id TEXT,
  semantic_tags_json TEXT NOT NULL DEFAULT '[]',
  action_metadata_json TEXT NOT NULL DEFAULT '{}',
  action_result_summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_accessed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_d1_action_ctx_principal_exp
  ON atax_action_context_records (principal_id, client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_d1_action_ctx_exp
  ON atax_action_context_records (expires_at);

CREATE TABLE IF NOT EXISTS atax_context_retrieval_cache (
  cache_key TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  client_id TEXT NOT NULL DEFAULT '',
  lookup_mode TEXT NOT NULL,
  action_id TEXT,
  working_brain_id TEXT,
  input_fingerprint TEXT NOT NULL,
  source_revisions_json TEXT NOT NULL DEFAULT '{}',
  retrieval_spec_json TEXT NOT NULL DEFAULT '{}',
  context_payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0,
  last_hit_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_d1_ctx_cache_principal_exp
  ON atax_context_retrieval_cache (principal_id, client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_d1_ctx_cache_exp
  ON atax_context_retrieval_cache (expires_at);

CREATE TABLE IF NOT EXISTS atax_capability_workflows (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'temporary',
  owner_subject TEXT NOT NULL,
  task_id TEXT,
  slug TEXT,
  name TEXT NOT NULL DEFAULT 'Untitled Workflow',
  description TEXT NOT NULL DEFAULT '',
  definition_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  last_run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_d1_cap_wf_owner_kind
  ON atax_capability_workflows (owner_subject, kind, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_d1_cap_wf_expires
  ON atax_capability_workflows (expires_at);

CREATE TABLE IF NOT EXISTS capability_workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_revision INTEGER NOT NULL DEFAULT 1,
  definition_snapshot_json TEXT NOT NULL DEFAULT '{}',
  owner_subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'admitted',
  node_summaries_json TEXT NOT NULL DEFAULT '[]',
  final_output_summary_json TEXT,
  failure_json TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  correlation_id TEXT,
  idempotency_key TEXT,
  inputs_snapshot_json TEXT NOT NULL DEFAULT '{}',
  budgets_json TEXT NOT NULL DEFAULT '{}',
  admitted_at TEXT,
  execution_mode TEXT NOT NULL DEFAULT 'event_driven',
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_d1_wf_runs_owner_started
  ON capability_workflow_runs (owner_subject, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_d1_wf_runs_wf_owner
  ON capability_workflow_runs (workflow_id, owner_subject, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_d1_wf_runs_idempotency
  ON capability_workflow_runs (owner_subject, workflow_id, idempotency_key);

CREATE TABLE IF NOT EXISTS workflow_node_dispatches (
  id TEXT PRIMARY KEY,
  dispatch_id TEXT UNIQUE NOT NULL,
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  owner_subject TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE NOT NULL,
  logical_key TEXT NOT NULL,
  target_class TEXT NOT NULL DEFAULT 'cloud_remote',
  target_worker_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  fencing_token INTEGER NOT NULL DEFAULT 1,
  lease_expires_at TEXT,
  envelope_json TEXT NOT NULL DEFAULT '{}',
  receipt_json TEXT,
  fmrl_correlation_id TEXT,
  fmrl_depth INTEGER NOT NULL DEFAULT 0,
  gravity_profile_id TEXT,
  selected_provider TEXT,
  selected_account TEXT,
  selected_resource_id TEXT,
  execution_evidence_json TEXT NOT NULL DEFAULT '[]',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  cancel_reason TEXT,
  error_code TEXT,
  error_message TEXT,
  accepted_at TEXT,
  heartbeat_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_d1_dispatches_poll
  ON workflow_node_dispatches (target_class, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_d1_dispatches_run
  ON workflow_node_dispatches (owner_subject, run_id, created_at ASC);

CREATE TABLE IF NOT EXISTS workflow_event_outbox (
  event_id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  event_type TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  dispatch_id TEXT,
  node_id TEXT,
  target_class TEXT,
  gravity_profile_id TEXT,
  correlation_id TEXT,
  idempotency_key TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  claimed_by TEXT,
  lease_expires_at TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_d1_outbox_pending
  ON workflow_event_outbox (status, target_class, created_at ASC);

CREATE TABLE IF NOT EXISTS capability_workflow_checkpoints (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  owner_subject TEXT NOT NULL,
  node_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT 'null',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  redacted INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL,
  expires_at TEXT,
  UNIQUE(workflow_id, run_id, node_id, phase)
);

CREATE INDEX IF NOT EXISTS idx_d1_checkpoints_lookup
  ON capability_workflow_checkpoints (owner_subject, workflow_id, run_id, node_id, phase);
