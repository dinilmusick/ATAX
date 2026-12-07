-- Schedule a single-worker-at-a-time provider quota refresh work trigger every 6 hours.
-- Follows the canonical atax_work_triggers + atax_work_trigger_dispatch_one_v1 single-worker pattern.

create or replace function public.atax_work_trigger_schedule_quota_refresh_v1()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_exists boolean := false;
  created uuid;
  dispatch_result jsonb := null;
begin
  -- Guard against duplicate concurrent or sub-6h quota refresh events
  select exists(
    select 1
    from public.atax_work_triggers
    where trigger_type = 'quota.refresh'
      and (
        status in ('queued', 'claimed', 'running')
        or created_at > now() - interval '6 hours'
      )
  ) into recent_exists;

  if recent_exists then
    return jsonb_build_object(
      'scheduled', false,
      'reason', 'quota_refresh_recent_or_active'
    );
  end if;

  insert into public.atax_work_triggers(
    trigger_type,
    payload,
    priority,
    expires_at,
    capacity_reserved,
    capacity_released,
    metadata
  ) values (
    'quota.refresh',
    jsonb_build_object(
      'staleOnly', false,
      'maxAgeSeconds', 21600,
      'refreshInferenceCapacity', true
    ),
    2,
    now() + interval '5 hours',
    false,
    true,
    jsonb_build_object(
      'maintenance', 'provider_quota_refresh_6h',
      'single_worker_only', true,
      'schedule', '0 */6 * * *'
    )
  ) returning trigger_id into created;

  -- Dispatch immediately to ONE active worker via the canonical single-worker dispatcher
  dispatch_result := public.atax_work_trigger_dispatch_one_v1();

  return jsonb_build_object(
    'scheduled', true,
    'trigger_id', created,
    'trigger_type', 'quota.refresh',
    'dispatch', dispatch_result
  );
end;
$$;

revoke all on function public.atax_work_trigger_schedule_quota_refresh_v1() from public, anon, authenticated;
grant execute on function public.atax_work_trigger_schedule_quota_refresh_v1() to service_role;

do $$
declare
  existing_job_id bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    select jobid into existing_job_id
    from cron.job
    where jobname = 'atax-quota-refresh-6h'
    limit 1;

    if existing_job_id is not null then
      perform cron.unschedule(existing_job_id);
    end if;

    perform cron.schedule(
      'atax-quota-refresh-6h',
      '0 */6 * * *',
      'select public.atax_work_trigger_schedule_quota_refresh_v1();'
    );
  end if;
end;
$$;
