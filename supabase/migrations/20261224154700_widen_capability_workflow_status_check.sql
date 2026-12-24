-- Keep the capability workflow projection compatible with admitted/event-driven runs.
-- capability_workflow_runs already accepts these lifecycle states; the projected
-- atax_capability_workflows row must accept them as well.

ALTER TABLE public.atax_capability_workflows
  DROP CONSTRAINT IF EXISTS atax_capability_workflows_status_check;

ALTER TABLE public.atax_capability_workflows
  ADD CONSTRAINT atax_capability_workflows_status_check
  CHECK (
    status IN (
      'draft',
      'queued',
      'admitted',
      'running',
      'completed',
      'failed',
      'blocked',
      'timed_out',
      'cancelled',
      'expired'
    )
  );