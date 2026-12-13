-- Durable control-plane metadata and append-only redacted audit log for ATAX Direct Provider Execution Grants.
-- SECURITY INVARIANT: Raw secret-bearing authorization material (bearer tokens, JWTs, signed URL query strings,
-- or provider credentials) MUST NEVER be stored in these tables.

create table if not exists public.delegated_execution_grants (
  grant_id text primary key,
  owner_subject text not null,
  actor_id text not null,
  provider text not null,
  account_alias text,
  operation text not null,
  resource text not null,
  method text not null check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  execution_mode text not null check (execution_mode in ('direct_delegated', 'direct_signed_operation', 'mediated')),
  grant_mode text not null check (grant_mode in ('single_use', 'limited_use', 'reusable_window')),
  max_uses integer check (max_uses is null or max_uses >= 1),
  uses_recorded integer not null default 0 check (uses_recorded >= 0),
  provider_enforces_use_limit boolean not null default false,
  renewable boolean not null default false,
  renewed_from_grant_id text references public.delegated_execution_grants(grant_id) on delete set null,
  idempotency_key text,
  status text not null default 'active' check (status in ('active', 'expired', 'revoked', 'exhausted')),
  endpoint_origin text not null,
  purpose text not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revocation_reason text,
  provider_revoked boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists idx_delegated_grants_owner_status
  on public.delegated_execution_grants (owner_subject, status, expires_at desc);

create index if not exists idx_delegated_grants_actor_issued
  on public.delegated_execution_grants (owner_subject, actor_id, issued_at desc);

create unique index if not exists idx_delegated_grants_idempotency
  on public.delegated_execution_grants (owner_subject, actor_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists public.delegated_execution_audit_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null check (event_type in (
    'direct_grant_issued',
    'direct_grant_renewed',
    'direct_grant_denied',
    'direct_grant_revoked',
    'direct_grant_used',
    'direct_grant_fallback_mediated'
  )),
  grant_id text references public.delegated_execution_grants(grant_id) on delete set null,
  owner_subject text not null,
  actor_id text not null,
  provider text not null,
  operation text not null,
  resource text not null,
  method text not null,
  execution_mode text not null,
  endpoint_origin text,
  reason text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_delegated_audit_owner_created
  on public.delegated_execution_audit_events (owner_subject, created_at desc);

alter table public.delegated_execution_grants enable row level security;
alter table public.delegated_execution_audit_events enable row level security;

drop policy if exists delegated_grants_owner_select on public.delegated_execution_grants;
create policy delegated_grants_owner_select on public.delegated_execution_grants
  for select to authenticated
  using (owner_subject = (auth.jwt() ->> 'sub'));

drop policy if exists delegated_audit_owner_select on public.delegated_execution_audit_events;
create policy delegated_audit_owner_select on public.delegated_execution_audit_events
  for select to authenticated
  using (owner_subject = (auth.jwt() ->> 'sub'));

-- Concurrency-safe usage recording RPC
create or replace function public.atax_direct_grant_record_usage_v1(
  grant_id_in text,
  owner_subject_in text,
  actor_id_in text
)
returns table (
  grant_id text,
  status text,
  uses_recorded integer,
  max_uses integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.delegated_execution_grants%rowtype;
begin
  select * into v_row
  from public.delegated_execution_grants g
  where g.grant_id = grant_id_in
    and g.owner_subject = owner_subject_in
    and g.actor_id = actor_id_in
  for update;

  if not found then
    raise exception 'Delegated execution grant not found or access denied.';
  end if;

  if v_row.status = 'revoked' then
    raise exception 'Delegated execution grant has been revoked.';
  end if;

  if v_row.expires_at <= now() then
    update public.delegated_execution_grants
    set status = 'expired', updated_at = now()
    where delegated_execution_grants.grant_id = grant_id_in;
    raise exception 'Delegated execution grant has expired.';
  end if;

  if v_row.max_uses is not null and v_row.uses_recorded >= v_row.max_uses then
    update public.delegated_execution_grants
    set status = 'exhausted', updated_at = now()
    where delegated_execution_grants.grant_id = grant_id_in;
    raise exception 'Delegated execution grant use limit reached.';
  end if;

  update public.delegated_execution_grants
  set
    uses_recorded = delegated_execution_grants.uses_recorded + 1,
    status = case
      when delegated_execution_grants.max_uses is not null
        and delegated_execution_grants.uses_recorded + 1 >= delegated_execution_grants.max_uses
      then 'exhausted'
      else 'active'
    end,
    updated_at = now()
  where delegated_execution_grants.grant_id = grant_id_in
  returning
    delegated_execution_grants.grant_id,
    delegated_execution_grants.status,
    delegated_execution_grants.uses_recorded,
    delegated_execution_grants.max_uses
  into grant_id, status, uses_recorded, max_uses;

  return next;
end;
$$;

-- Concurrency-safe revocation RPC
create or replace function public.atax_direct_grant_revoke_v1(
  grant_id_in text,
  owner_subject_in text,
  reason_in text default 'revoked_by_owner',
  provider_revoked_in boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.delegated_execution_grants
  set
    status = 'revoked',
    revoked_at = coalesce(revoked_at, now()),
    revocation_reason = coalesce(nullif(trim(reason_in), ''), 'revoked_by_owner'),
    provider_revoked = provider_revoked or provider_revoked_in,
    updated_at = now()
  where grant_id = grant_id_in
    and owner_subject = owner_subject_in;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;
