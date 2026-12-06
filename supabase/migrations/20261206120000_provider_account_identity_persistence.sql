-- Provider Account Identity Persistence, Listing & Resolution
-- Extends atax_private.provider_accounts with normalized provider identity fields
-- and updates MCP/Control-Plane RPCs to persist and return non-secret identity data.

alter table atax_private.provider_accounts
  add column if not exists metadata jsonb not null default '{}'::jsonb,
  add column if not exists policy_constraints jsonb not null default '{}'::jsonb,
  add column if not exists verified_identity text,
  add column if not exists canonical_username text,
  add column if not exists display_name text,
  add column if not exists account_name text,
  add column if not exists primary_email text,
  add column if not exists organization_name text,
  add column if not exists verification_status text not null default 'unverified',
  add column if not exists verified_at timestamptz,
  add column if not exists identity_profile jsonb not null default '{}'::jsonb,
  add column if not exists last_probe_ok boolean,
  add column if not exists last_probe_status integer,
  add column if not exists last_probe_summary text,
  add column if not exists last_probe_at timestamptz;

create index if not exists idx_provider_accounts_identity_lookup
  on atax_private.provider_accounts (owner_subject, provider, lower(canonical_username), lower(primary_email));

create index if not exists idx_provider_accounts_provider_account_id
  on atax_private.provider_accounts (owner_subject, provider, provider_account_id)
  where provider_account_id is not null;

-- Upsert normalized non-secret provider identity onto an existing provider account.
create or replace function public.atax_mcp_provider_identity_upsert_v1(
  owner_subject_in text,
  provider_in text,
  alias_in text,
  identity_in jsonb,
  actor_subject_in text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'atax_private'
as $function$
declare
  configured_owner text;
  connection_id uuid;
  v_status text;
  v_verified_at timestamptz;
  v_provider_account_id text;
  v_canonical_username text;
  v_display_name text;
  v_account_name text;
  v_primary_email text;
  v_org_name text;
  v_verified_identity text;
  v_profile jsonb;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner
     or (actor_subject_in is not null and actor_subject_in is distinct from configured_owner) then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  if identity_in is null or jsonb_typeof(identity_in) <> 'object' then
    raise exception 'Invalid provider identity payload';
  end if;

  select id into connection_id
    from atax_private.provider_accounts
   where owner_subject = configured_owner
     and provider = lower(trim(provider_in))
     and alias = upper(trim(alias_in))
   for update;

  if connection_id is null then
    raise exception 'Provider account not found';
  end if;

  v_status := coalesce(nullif(trim(identity_in->>'verification_status'), ''), 'unverified');
  if v_status not in ('verified', 'unverified', 'stale', 'unavailable', 'permission_denied', 'unsupported', 'ambiguous') then
    v_status := 'unverified';
  end if;

  begin
    v_verified_at := nullif(trim(identity_in->>'verified_at'), '')::timestamptz;
  exception when others then
    v_verified_at := null;
  end;

  v_provider_account_id := nullif(trim(identity_in->>'provider_account_id'), '');
  v_canonical_username := nullif(trim(identity_in->>'canonical_username'), '');
  v_display_name := nullif(trim(identity_in->>'display_name'), '');
  v_account_name := nullif(trim(identity_in->>'account_name'), '');
  v_primary_email := nullif(trim(identity_in->>'primary_email'), '');
  v_org_name := nullif(trim(identity_in->>'organization_name'), '');
  v_verified_identity := coalesce(
    nullif(trim(identity_in->>'verified_identity'), ''),
    case when v_canonical_username is not null then '@' || ltrim(v_canonical_username, '@') else null end,
    v_primary_email,
    v_display_name,
    v_account_name,
    v_org_name,
    v_provider_account_id
  );

  -- Strip any accidental secret-looking keys before storing identity_profile
  v_profile := identity_in - array['token', 'credential', 'secret', 'password', 'api_key', 'apiKey', 'authorization'];

  update atax_private.provider_accounts
     set provider_account_id = coalesce(v_provider_account_id, provider_account_id),
         verified_identity = coalesce(v_verified_identity, verified_identity),
         canonical_username = coalesce(v_canonical_username, canonical_username),
         display_name = coalesce(v_display_name, display_name),
         account_name = coalesce(v_account_name, account_name),
         primary_email = coalesce(v_primary_email, primary_email),
         organization_name = coalesce(v_org_name, organization_name),
         verification_status = v_status,
         verified_at = coalesce(v_verified_at, verified_at),
         identity_profile = v_profile,
         updated_at = now()
   where id = connection_id;

  return jsonb_build_object(
    'id', connection_id,
    'provider', lower(trim(provider_in)),
    'alias', upper(trim(alias_in)),
    'provider_account_id', v_provider_account_id,
    'verified_identity', v_verified_identity,
    'canonical_username', v_canonical_username,
    'display_name', v_display_name,
    'account_name', v_account_name,
    'primary_email', v_primary_email,
    'organization_name', v_org_name,
    'verification_status', v_status,
    'verified_at', v_verified_at
  );
end;
$function$;

-- Probe audit v2: records audit event + updates probe status and normalized identity.
create or replace function public.atax_mcp_audit_provider_test_v2(
  provider_in text,
  alias_in text,
  ok_in boolean,
  status_code_in integer,
  actor_subject_in text,
  verified_identity_in text default null,
  summary_in text default null,
  identity_in jsonb default null
)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog', 'atax_private'
as $function$
declare
  configured_owner text;
  connection_id uuid;
  v_status text;
  v_profile jsonb;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if actor_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  select id into connection_id
    from atax_private.provider_accounts
   where owner_subject = configured_owner
     and provider = lower(trim(provider_in))
     and alias = upper(trim(alias_in))
   for update;

  if connection_id is null then
    raise exception 'Provider account not found';
  end if;

  insert into atax_private.provider_credential_audit
    (actor_subject, owner_subject, account_id, provider, alias, action)
  values
    (configured_owner, configured_owner, connection_id, lower(trim(provider_in)), upper(trim(alias_in)), 'test');

  v_status := coalesce(
    nullif(trim(identity_in->>'verification_status'), ''),
    case
      when ok_in then 'verified'
      when status_code_in in (401, 403) then 'permission_denied'
      when status_code_in = 501 then 'unsupported'
      else 'unavailable'
    end
  );
  if v_status not in ('verified', 'unverified', 'stale', 'unavailable', 'permission_denied', 'unsupported', 'ambiguous') then
    v_status := case when ok_in then 'verified' else 'unavailable' end;
  end if;

  v_profile := case
    when identity_in is not null and jsonb_typeof(identity_in) = 'object'
      then identity_in - array['token', 'credential', 'secret', 'password', 'api_key', 'apiKey', 'authorization']
    else null
  end;

  update atax_private.provider_accounts
     set last_probe_ok = ok_in,
         last_probe_status = status_code_in,
         last_probe_summary = left(coalesce(summary_in, ''), 500),
         last_probe_at = now(),
         verified_identity = coalesce(nullif(trim(verified_identity_in), ''), nullif(trim(v_profile->>'verified_identity'), ''), verified_identity),
         canonical_username = coalesce(nullif(trim(v_profile->>'canonical_username'), ''), canonical_username),
         display_name = coalesce(nullif(trim(v_profile->>'display_name'), ''), display_name),
         account_name = coalesce(nullif(trim(v_profile->>'account_name'), ''), account_name),
         primary_email = coalesce(nullif(trim(v_profile->>'primary_email'), ''), primary_email),
         organization_name = coalesce(nullif(trim(v_profile->>'organization_name'), ''), organization_name),
         provider_account_id = coalesce(nullif(trim(v_profile->>'provider_account_id'), ''), provider_account_id),
         verification_status = v_status,
         verified_at = case when ok_in then now() else verified_at end,
         identity_profile = coalesce(v_profile, identity_profile),
         updated_at = now()
   where id = connection_id;
end;
$function$;

-- Upsert provider v2: supports metadata and policy_constraints while preserving Vault storage.
create or replace function public.atax_mcp_upsert_provider_v2(
  owner_subject_in text,
  provider_in text,
  alias_in text,
  credential_in text,
  actor_subject_in text,
  account_id_in text default null,
  enabled_in boolean default true,
  metadata_in jsonb default '{}'::jsonb,
  policy_constraints_in jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path to 'pg_catalog', 'atax_private', 'vault'
as $function$
declare
  connection_id uuid;
  v_meta jsonb;
  v_policy jsonb;
begin
  connection_id := public.atax_mcp_upsert_provider_v1(
    owner_subject_in,
    provider_in,
    alias_in,
    credential_in,
    actor_subject_in,
    account_id_in,
    enabled_in
  );

  v_meta := case when metadata_in is not null and jsonb_typeof(metadata_in) = 'object' then metadata_in else '{}'::jsonb end;
  v_policy := case when policy_constraints_in is not null and jsonb_typeof(policy_constraints_in) = 'object' then policy_constraints_in else '{}'::jsonb end;

  update atax_private.provider_accounts
     set metadata = v_meta,
         policy_constraints = v_policy,
         updated_at = now()
   where id = connection_id;

  return connection_id;
end;
$function$;

-- Provider summary v2 (and updated v1) returning persisted identity & probe fields (zero secrets).
create or replace function public.atax_mcp_provider_summary_v2(owner_subject_in text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'atax_private'
as $function$
declare
  configured_owner text;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  return (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'provider', p.provider,
          'alias', p.alias,
          'accountId', p.provider_account_id,
          'enabled', p.enabled,
          'metadata', p.metadata,
          'policyConstraints', p.policy_constraints,
          'verifiedIdentity', p.verified_identity,
          'canonicalUsername', p.canonical_username,
          'displayName', p.display_name,
          'accountName', p.account_name,
          'primaryEmail', p.primary_email,
          'organizationName', p.organization_name,
          'verificationStatus', p.verification_status,
          'verifiedAt', p.verified_at,
          'identityProfile', p.identity_profile,
          'lastProbeOk', p.last_probe_ok,
          'lastProbeStatus', p.last_probe_status,
          'lastProbeSummary', p.last_probe_summary,
          'lastProbeAt', p.last_probe_at,
          'createdAt', p.created_at,
          'updatedAt', p.updated_at
        )
        order by p.provider, p.alias
      ),
      '[]'::jsonb
    )
    from atax_private.provider_accounts p
    where p.owner_subject = configured_owner
  );
end;
$function$;

create or replace function public.atax_mcp_provider_summary_v1(owner_subject_in text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'atax_private'
as $function$
begin
  return public.atax_mcp_provider_summary_v2(owner_subject_in);
end;
$function$;

-- Runtime config v1: include non-secret persisted identity & probe fields alongside decrypted tokens.
create or replace function public.atax_mcp_runtime_config_v1()
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'atax_private', 'vault'
as $function$
declare
  policy jsonb;
  accounts jsonb;
  configured_owner text;
begin
  select settings into policy
    from atax_private.mcp_server_settings
   where id = true;

  if policy is null then
    raise exception 'ATAX MCP policy unavailable';
  end if;

  configured_owner := nullif(trim(policy->>'MCP_OWNER_SUBJECT'), '');
  if configured_owner is null or length(configured_owner) not between 3 and 200 then
    return jsonb_build_object('settings', policy, 'accounts', '[]'::jsonb);
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'provider', p.provider,
        'alias', p.alias,
        'token', v.decrypted_secret,
        'accountId', p.provider_account_id,
        'enabled', p.enabled,
        'metadata', p.metadata,
        'policyConstraints', p.policy_constraints,
        'verifiedIdentity', p.verified_identity,
        'canonicalUsername', p.canonical_username,
        'displayName', p.display_name,
        'accountName', p.account_name,
        'primaryEmail', p.primary_email,
        'organizationName', p.organization_name,
        'verificationStatus', p.verification_status,
        'verifiedAt', p.verified_at,
        'identityProfile', p.identity_profile,
        'lastProbeOk', p.last_probe_ok,
        'lastProbeStatus', p.last_probe_status,
        'lastProbeSummary', p.last_probe_summary,
        'lastProbeAt', p.last_probe_at
      )
      order by p.provider, p.alias
    ),
    '[]'::jsonb
  )
  into accounts
  from atax_private.provider_accounts p
  join vault.decrypted_secrets v on v.id = p.vault_secret_id
  where p.enabled and p.owner_subject = configured_owner;

  return jsonb_build_object('settings', policy, 'accounts', accounts);
end;
$function$;

revoke all on function public.atax_mcp_provider_identity_upsert_v1(text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.atax_mcp_provider_identity_upsert_v1(text, text, text, jsonb, text) to service_role;

revoke all on function public.atax_mcp_audit_provider_test_v2(text, text, boolean, integer, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.atax_mcp_audit_provider_test_v2(text, text, boolean, integer, text, text, text, jsonb) to service_role;

revoke all on function public.atax_mcp_upsert_provider_v2(text, text, text, text, text, text, boolean, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.atax_mcp_upsert_provider_v2(text, text, text, text, text, text, boolean, jsonb, jsonb) to service_role;

revoke all on function public.atax_mcp_provider_summary_v2(text) from public, anon, authenticated;
grant execute on function public.atax_mcp_provider_summary_v2(text) to service_role;
