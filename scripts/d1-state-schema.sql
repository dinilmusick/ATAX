PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS atax_state_records (
  table_name TEXT NOT NULL,
  record_key TEXT NOT NULL,
  owner_subject TEXT,
  field_id TEXT,
  field_workflow_id TEXT,
  field_run_id TEXT,
  field_node_id TEXT,
  field_session_id TEXT,
  field_session_hash TEXT,
  field_cache_key TEXT,
  field_provider TEXT,
  field_alias TEXT,
  field_slug TEXT,
  field_status TEXT,
  row_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (table_name, record_key)
);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_updated
  ON atax_state_records(table_name, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_owner_updated
  ON atax_state_records(owner_subject, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_id
  ON atax_state_records(table_name, field_id);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_workflow
  ON atax_state_records(table_name, field_workflow_id);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_run
  ON atax_state_records(table_name, field_run_id);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_session
  ON atax_state_records(table_name, field_session_id);
CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_session_hash
  ON atax_state_records(table_name, field_session_hash);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_provider_alias
  ON atax_state_records(table_name, field_provider, field_alias);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_slug
  ON atax_state_records(table_name, field_slug);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_table_status
  ON atax_state_records(table_name, field_status);

CREATE INDEX IF NOT EXISTS idx_atax_state_records_expires
  ON atax_state_records(expires_at);

CREATE TABLE IF NOT EXISTS atax_state_table_meta (
  table_name TEXT PRIMARY KEY,
  primary_keys_json TEXT NOT NULL,
  source_schema TEXT NOT NULL,
  row_count_at_export INTEGER NOT NULL DEFAULT 0,
  exported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS atax_state_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic TEXT NOT NULL,
  table_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT,
  commit_timestamp TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_atax_state_events_topic_id
  ON atax_state_events(topic, event_id);

CREATE INDEX IF NOT EXISTS idx_atax_state_events_retention
  ON atax_state_events(commit_timestamp);
