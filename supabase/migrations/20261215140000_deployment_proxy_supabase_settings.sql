-- Store deployment proxy credentials and MCP tool surface configuration in Supabase
-- (atax_private.mcp_server_settings) instead of Cloudflare Worker env vars/secrets.
-- Cloudflare Workers only need ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY.

CREATE OR REPLACE FUNCTION public.atax_mcp_set_settings_v1(
  settings_in jsonb,
  actor_subject_in text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, atax_private
AS $$
DECLARE item record;
BEGIN
  IF settings_in IS NULL OR jsonb_typeof(settings_in) <> 'object' OR
     actor_subject_in IS NULL OR length(actor_subject_in) NOT BETWEEN 3 AND 200
  THEN RAISE EXCEPTION 'Invalid ATAX MCP settings'; END IF;

  FOR item IN SELECT key, value FROM jsonb_each(settings_in) LOOP
    IF item.key NOT IN (
      'MCP_OWNER_SUBJECT', 'MCP_GITHUB_OWNER', 'MCP_FMRL_ALLOWED_TARGETS',
      'MCP_SHARED_TOKEN_SHA256', 'MCP_SHARED_SUBJECT', 'MCP_SHARED_SCOPES',
      'ATAX_LOCAL_WORKER_TOKEN_SHA256',
      'CODESPACES_EXEC_BRIDGE_URL', 'CODESPACES_EXEC_BRIDGE_TOKEN',
      'MCP_ATAX_OWNER_JWT_SUBJECT', 'MCP_AUTH_OWNER_SCOPES',
      'MCP_AUTH_AUTHORIZATION_SERVER', 'MCP_AUTH_ISSUER', 'MCP_AUTH_JWKS_URL',
      'MCP_AUTH_AUDIENCE', 'MCP_ALLOWED_ORIGINS',
      'FRNES_URL', 'FRNES_SERVICE_TOKEN',
      'SOCKET_AUTH_ISSUER', 'SOCKET_AUTH_JWKS_URL', 'SOCKET_AUTH_AUDIENCE',
      'SOCKET_AUTH_CLIENT_ID', 'SOCKET_WORKFLOW_CATALOG_JSON', 'SOCKET_MODEL_ID',
      'ATAX_PROXY_SHARED_TOKEN', 'ATAX_DEPLOYMENT_TOKENS', 'MCP_TOOL_SURFACE'
    ) OR jsonb_typeof(item.value) <> 'string' OR length(item.value::text) > 16386
    THEN RAISE EXCEPTION 'Unsupported ATAX MCP setting'; END IF;
  END LOOP;

  UPDATE atax_private.mcp_server_settings
  SET settings = settings_in, updated_by = actor_subject_in, updated_at = now()
  WHERE id = true;

  INSERT INTO atax_private.provider_credential_audit
    (actor_subject, owner_subject, action)
  VALUES (actor_subject_in, coalesce(settings_in->>'MCP_OWNER_SUBJECT', actor_subject_in), 'settings');
END $$;

-- Idempotently seed ATAX_PROXY_SHARED_TOKEN in canonical Supabase settings if missing,
-- so all ATAX deployments sharing this Supabase backend can authenticate cross-deployment
-- proxy calls without setting any extra Cloudflare Worker secrets.
UPDATE atax_private.mcp_server_settings
SET settings = jsonb_set(
      coalesce(settings, '{}'::jsonb),
      '{ATAX_PROXY_SHARED_TOKEN}',
      to_jsonb('atax_proxy_' || encode(extensions.gen_random_bytes(32), 'hex')),
      true
    ),
    updated_at = now()
WHERE id = true
  AND length(coalesce(settings->>'ATAX_PROXY_SHARED_TOKEN', '')) < 12;
