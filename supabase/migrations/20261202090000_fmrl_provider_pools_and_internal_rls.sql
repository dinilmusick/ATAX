-- FMRL provider/account pool registry and internal RLS hardening.
-- A pool is reusable for 48 hours; provider adapters create/retire the actual
-- repository and use this table as the durable lease registry.
create table if not exists atax_private.fmrl_pools (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  account_alias text not null,
  repository_provider text not null,
  repository_full_name text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  retired_at timestamptz,
  status text not null default 'active'
    check (status in ('active','retiring','retired','blocked')),
  generation bigint not null default 1,
  metadata jsonb not null default '{}'::jsonb,
  constraint fmrl_pools_expiry_after_creation check (expires_at > created_at),
  constraint fmrl_pools_repository_name_nonempty check (length(trim(repository_full_name)) > 0),
  constraint fmrl_pools_provider_nonempty check (length(trim(provider)) > 0),
  constraint fmrl_pools_account_nonempty check (length(trim(account_alias)) > 0)
);

create unique index if not exists fmrl_pools_one_active_per_provider_account
  on atax_private.fmrl_pools(provider, account_alias)
  where status = 'active';

create index if not exists fmrl_pools_expiry_idx
  on atax_private.fmrl_pools(expires_at)
  where status in ('active','retiring');

alter table atax_private.fmrl_pools enable row level security;
revoke all on atax_private.fmrl_pools from anon, authenticated;

do $$
begin
  if to_regclass('atax_claims.repository_write_claims') is not null then
    execute 'alter table atax_claims.repository_write_claims enable row level security';
    execute 'revoke all on atax_claims.repository_write_claims from anon, authenticated';
  end if;
end $$;
alter table atax_private.mcp_preemptive_guidance enable row level security;
revoke all on atax_private.mcp_preemptive_guidance from anon, authenticated;
