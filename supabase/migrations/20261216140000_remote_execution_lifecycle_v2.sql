-- Remote Execution Lifecycle v2:
-- 1. Worker identity vs session identity (worker_session_id)
-- 2. Separated liveness (connection_state) vs execution availability (execution_state)
-- 3. Full job lifecycle state machine (queued -> leased -> starting -> running -> cancelling/succeeded/failed/cancelled/orphaned)
-- 4. Execution fencing (execution_id, lease_id, lease_expires_at) & server-side cancellation watchdog (cancel_requested_at, cancel_deadline_at, cancel_ack_at)
-- 5. Message delivery acknowledgement lifecycle (queued -> dispatched -> received -> displayed/read)

ALTER TABLE public.atax_local_workers
  ADD COLUMN IF NOT EXISTS worker_session_id text,
  ADD COLUMN IF NOT EXISTS connection_state text NOT NULL DEFAULT 'connected',
  ADD COLUMN IF NOT EXISTS execution_state text NOT NULL DEFAULT 'available',
  ADD COLUMN IF NOT EXISTS current_execution_id text,
  ADD COLUMN IF NOT EXISTS current_phase text,
  ADD COLUMN IF NOT EXISTS last_progress_at timestamptz;

ALTER TABLE public.atax_local_workers
  DROP CONSTRAINT IF EXISTS atax_local_workers_connection_state_check;
ALTER TABLE public.atax_local_workers
  ADD CONSTRAINT atax_local_workers_connection_state_check
  CHECK (connection_state IN ('connected', 'stale', 'offline'));

ALTER TABLE public.atax_local_workers
  DROP CONSTRAINT IF EXISTS atax_local_workers_execution_state_check;
ALTER TABLE public.atax_local_workers
  ADD CONSTRAINT atax_local_workers_execution_state_check
  CHECK (execution_state IN ('available', 'busy', 'suspended', 'draining', 'disabled'));

ALTER TABLE public.atax_local_worker_jobs
  ADD COLUMN IF NOT EXISTS worker_session_id text,
  ADD COLUMN IF NOT EXISTS execution_id text,
  ADD COLUMN IF NOT EXISTS lease_id text,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_deadline_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_ack_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS last_progress_at timestamptz;

ALTER TABLE public.atax_local_worker_jobs
  DROP CONSTRAINT IF EXISTS atax_local_worker_jobs_status_check;
ALTER TABLE public.atax_local_worker_jobs
  ADD CONSTRAINT atax_local_worker_jobs_status_check
  CHECK (status IN ('queued', 'leased', 'starting', 'running', 'cancelling', 'succeeded', 'failed', 'cancelled', 'orphaned'));

CREATE INDEX IF NOT EXISTS idx_atax_local_worker_jobs_active_reap
  ON public.atax_local_worker_jobs (status, cancel_deadline_at, lease_expires_at)
  WHERE status IN ('leased', 'starting', 'running', 'cancelling');

ALTER TABLE public.atax_remote_messages
  ADD COLUMN IF NOT EXISTS worker_session_id text,
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS ack_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_attempt integer NOT NULL DEFAULT 1;

ALTER TABLE public.atax_remote_messages
  DROP CONSTRAINT IF EXISTS atax_remote_messages_delivery_status_check;
ALTER TABLE public.atax_remote_messages
  ADD CONSTRAINT atax_remote_messages_delivery_status_check
  CHECK (delivery_status IN ('queued', 'dispatched', 'received', 'displayed', 'read'));
