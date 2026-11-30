-- Ensure MCP_AUTH_OWNER_SCOPES includes atax:supabase:read and atax:supabase:write
-- so the single-tenant owner principal can use all Supabase management, SQL, and migration tools.

DO $$
DECLARE
  current_scopes text;
  updated_scopes text;
BEGIN
  IF to_regclass('atax_private.mcp_server_settings') IS NOT NULL THEN
    SELECT COALESCE(settings->>'MCP_AUTH_OWNER_SCOPES', '')
      INTO current_scopes
      FROM atax_private.mcp_server_settings
     WHERE id = true;

    updated_scopes := trim(current_scopes);

    IF updated_scopes = '' THEN
      updated_scopes := 'atax:read atax:write atax:verify atax:github:read atax:github:create atax:cloudflare:read atax:supabase:read atax:supabase:write atax:fmrl:execute';
    ELSE
      IF position('atax:supabase:read' IN updated_scopes) = 0 THEN
        updated_scopes := updated_scopes || ' atax:supabase:read';
      END IF;
      IF position('atax:supabase:write' IN updated_scopes) = 0 THEN
        updated_scopes := updated_scopes || ' atax:supabase:write';
      END IF;
    END IF;

    UPDATE atax_private.mcp_server_settings
       SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{MCP_AUTH_OWNER_SCOPES}', to_jsonb(updated_scopes), true),
           updated_at = now()
     WHERE id = true;
  END IF;
END
$$;
