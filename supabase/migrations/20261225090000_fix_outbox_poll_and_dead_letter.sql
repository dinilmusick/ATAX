-- Fix workflow_event_outbox head-of-line starvation by workflow.admitted rows,
-- dead-letter poison-pill events after 5 delivery attempts, and allow acking
-- priority-drained pending outbox events.

UPDATE public.workflow_event_outbox
SET status = 'processed',
    processed_at = NOW()
WHERE event_type = 'workflow.admitted'
  AND status IN ('pending', 'claimed');

CREATE INDEX IF NOT EXISTS idx_workflow_event_outbox_dispatch_ready
  ON public.workflow_event_outbox (target_class, created_at ASC)
  WHERE event_type = 'dispatch.ready' AND status IN ('pending', 'claimed');

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_outbox_poll_v1(
  consumer_id_in TEXT,
  target_classes_in TEXT[] DEFAULT NULL,
  limit_in INTEGER DEFAULT 10,
  lease_seconds_in INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER := LEAST(50, GREATEST(1, COALESCE(limit_in, 10)));
  v_lease INTEGER := LEAST(300, GREATEST(5, COALESCE(lease_seconds_in, 30)));
  v_now TIMESTAMPTZ := NOW();
  v_has_target_filter BOOLEAN := (target_classes_in IS NOT NULL AND COALESCE(cardinality(target_classes_in), 0) > 0);
  v_rows JSONB;
BEGIN
  IF consumer_id_in IS NULL OR btrim(consumer_id_in) = '' THEN
    RAISE EXCEPTION 'consumer_id_in is required';
  END IF;

  UPDATE public.workflow_event_outbox
  SET status = 'dead_letter',
      processed_at = v_now
  WHERE (
    status = 'pending'
    OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
  )
    AND delivery_attempts >= 5;

  WITH picked AS (
    SELECT event_id
    FROM public.workflow_event_outbox
    WHERE (
      status = 'pending'
      OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
    )
      AND delivery_attempts < 5
      AND (
        NOT v_has_target_filter
        OR (event_type = 'dispatch.ready' AND target_class = ANY(target_classes_in))
      )
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limit
  ),
  updated AS (
    UPDATE public.workflow_event_outbox o
    SET status = 'claimed',
        claimed_by = consumer_id_in,
        lease_expires_at = v_now + make_interval(secs => v_lease),
        delivery_attempts = o.delivery_attempts + 1
    FROM picked
    WHERE o.event_id = picked.event_id
    RETURNING o.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(updated)), '[]'::jsonb)
  INTO v_rows
  FROM updated;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_outbox_ack_v1(
  consumer_id_in TEXT,
  event_id_in TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated public.workflow_event_outbox%ROWTYPE;
BEGIN
  IF consumer_id_in IS NULL OR btrim(consumer_id_in) = '' THEN
    RAISE EXCEPTION 'consumer_id_in is required';
  END IF;
  IF event_id_in IS NULL OR btrim(event_id_in) = '' THEN
    RAISE EXCEPTION 'event_id_in is required';
  END IF;

  UPDATE public.workflow_event_outbox
  SET status = 'processed',
      claimed_by = COALESCE(claimed_by, consumer_id_in),
      processed_at = NOW()
  WHERE event_id = event_id_in
    AND (
      status = 'pending'
      OR (status = 'claimed' AND (claimed_by IS NULL OR claimed_by = consumer_id_in))
    )
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('acked', false, 'eventId', event_id_in);
  END IF;

  RETURN jsonb_build_object(
    'acked', true,
    'eventId', v_updated.event_id,
    'status', v_updated.status,
    'processedAt', v_updated.processed_at
  );
END;
$$;
