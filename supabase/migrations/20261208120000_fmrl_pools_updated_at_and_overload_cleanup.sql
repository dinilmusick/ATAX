-- Ensure atax_private.fmrl_pools has updated_at column required by
-- atax_fmrl_pool_lease_v1, atax_fmrl_pool_release_v1, and atax_fmrl_pool_retire_v1,
-- and drop legacy 2-arg/4-arg FMRL overloads so PostgREST resolves unambiguous RPCs.

alter table atax_private.fmrl_pools
  add column if not exists updated_at timestamptz not null default now();

drop function if exists public.atax_fmrl_pool_lease_v1(text, text);
drop function if exists public.atax_fmrl_pool_register_v1(text, text, text, text);
