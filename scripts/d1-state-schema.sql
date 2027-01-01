PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS atax_state_records (
  table_name TEXT NOT NULL,
  record_key TEXT NOT NULL,
  owner_subject TEXT NOT NULL DEFAULT '',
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
  PRIMARY KEY (table_name, owner_subject, record_key)
) WITHOUT ROWID;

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
