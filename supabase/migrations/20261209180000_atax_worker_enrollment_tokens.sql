-- Per-device scoped worker tokens + zero-polling Supabase Realtime device enrollment

create table if not exists public.atax_local_worker_tokens (
  token_id text primary key,
  token_sha256 text not null unique,
  worker_id text,
  platform text not null default '',
  device_name text not null default '',
  approved_by text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists idx_atax_local_worker_tokens_sha_active
  on public.atax_local_worker_tokens (token_sha256)
  where revoked_at is null;

create table if not exists public.atax_worker_enrollments (
  session_id text primary key,
  user_code text not null unique,
  pair_secret_sha256 text not null,
  worker_id text not null,
  hostname text not null default '',
  platform text not null default '',
  arch text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'denied', 'claimed', 'expired')),
  issued_token text,
  token_id text references public.atax_local_worker_tokens(token_id) on delete set null,
  approved_by text,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_worker_enrollments_user_code
  on public.atax_worker_enrollments (user_code);

alter table public.atax_local_worker_tokens enable row level security;
alter table public.atax_worker_enrollments enable row level security;

-- Atomic one-time claim of an approved pairing token so plaintext issued_token
-- is wiped immediately upon delivery to the enrolling device.
create or replace function public.atax_claim_worker_enrollment_v1(
  session_id_in text,
  pair_secret_sha256_in text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  row_rec public.atax_worker_enrollments%rowtype;
begin
  if session_id_in is null or pair_secret_sha256_in is null then
    return null;
  end if;

  select *
  into row_rec
  from public.atax_worker_enrollments
  where session_id = session_id_in
    and pair_secret_sha256 = pair_secret_sha256_in
    and status = 'approved'
    and issued_token is not null
    and expires_at > now()
  for update;

  if not found then
    return null;
  end if;

  update public.atax_worker_enrollments
  set status = 'claimed',
      issued_token = null,
      updated_at = now()
  where session_id = row_rec.session_id;

  return jsonb_build_object(
    'session_id', row_rec.session_id,
    'user_code', row_rec.user_code,
    'worker_id', row_rec.worker_id,
    'token_id', row_rec.token_id,
    'token', row_rec.issued_token,
    'approved_by', row_rec.approved_by
  );
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'atax_worker_enrollments'
  ) then
    alter publication supabase_realtime add table public.atax_worker_enrollments;
  end if;
end $$;
