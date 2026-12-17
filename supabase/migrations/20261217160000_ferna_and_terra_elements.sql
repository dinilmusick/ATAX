-- ATAX Elemental Substrate: Ferna (Fire — Dev/Build/Compile Furnaces) & Terra (Earth — Deployed App Burrows)
-- Consolidates compute environments into Ferna Furnaces & Ferna Shards,
-- and deployment/live app environments into Terra Burrows, Terra Shards, and Capability Links.

CREATE TABLE IF NOT EXISTS public.ferna_furnaces (
  id TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'default',
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  stack_profile TEXT NOT NULL DEFAULT 'custom',
  language TEXT NOT NULL DEFAULT '',
  framework TEXT NOT NULL DEFAULT '',
  attached_repo_url TEXT,
  attached_repo_branch TEXT DEFAULT 'main',
  status TEXT NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready', 'building', 'active', 'degraded', 'paused', 'archived')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, slug)
);

CREATE TABLE IF NOT EXISTS public.ferna_shards (
  id TEXT PRIMARY KEY,
  furnace_id TEXT NOT NULL REFERENCES public.ferna_furnaces(id) ON DELETE CASCADE,
  category TEXT NOT NULL
    CHECK (category IN ('ci', 'container', 'worker')),
  provider TEXT NOT NULL,
  provider_account_id TEXT,
  remote_worker_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT true,
  quota_used DOUBLE PRECISION,
  quota_total DOUBLE PRECISION,
  quota_unit TEXT,
  health_status TEXT NOT NULL DEFAULT 'healthy'
    CHECK (health_status IN ('healthy', 'degraded', 'offline', 'unknown')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ferna_furnaces_owner
  ON public.ferna_furnaces (owner_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ferna_shards_furnace
  ON public.ferna_shards (furnace_id, category);

CREATE TABLE IF NOT EXISTS public.terra_burrows (
  id TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'default',
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  app_url TEXT,
  ui_enabled BOOLEAN NOT NULL DEFAULT true,
  core_repo_url TEXT,
  furnace_id TEXT REFERENCES public.ferna_furnaces(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft', 'deploying', 'active', 'degraded', 'paused', 'offline', 'archived')),
  health_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (health_status IN ('healthy', 'degraded', 'offline', 'unknown')),
  last_deployed_at TIMESTAMPTZ,
  controls JSONB NOT NULL DEFAULT '{"canRedeploy":true,"canRestart":true,"canPause":true,"canOpenUi":true}'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, slug)
);

CREATE TABLE IF NOT EXISTS public.terra_shards (
  id TEXT PRIMARY KEY,
  burrow_id TEXT NOT NULL REFERENCES public.terra_burrows(id) ON DELETE CASCADE,
  category TEXT NOT NULL
    CHECK (category IN ('edge', 'hosting', 'container', 'worker')),
  provider TEXT NOT NULL,
  provider_account_id TEXT,
  remote_worker_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  region TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  quota_used DOUBLE PRECISION,
  quota_total DOUBLE PRECISION,
  quota_unit TEXT,
  health_status TEXT NOT NULL DEFAULT 'healthy'
    CHECK (health_status IN ('healthy', 'degraded', 'offline', 'unknown')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.terra_burrow_capabilities (
  id TEXT PRIMARY KEY,
  burrow_id TEXT NOT NULL REFERENCES public.terra_burrows(id) ON DELETE CASCADE,
  capability_id TEXT NOT NULL,
  capability_slug TEXT NOT NULL DEFAULT '',
  capability_name TEXT NOT NULL DEFAULT '',
  link_mode TEXT NOT NULL DEFAULT 'endpoint'
    CHECK (link_mode IN ('endpoint', 'mcp', 'ui_embed', 'webhook')),
  endpoint_path TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (burrow_id, capability_id)
);

CREATE INDEX IF NOT EXISTS idx_terra_burrows_owner
  ON public.terra_burrows (owner_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_terra_shards_burrow
  ON public.terra_shards (burrow_id, category);
CREATE INDEX IF NOT EXISTS idx_terra_burrow_capabilities_burrow
  ON public.terra_burrow_capabilities (burrow_id);
CREATE INDEX IF NOT EXISTS idx_terra_burrow_capabilities_cap
  ON public.terra_burrow_capabilities (capability_id);

ALTER TABLE public.ferna_furnaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ferna_shards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.terra_burrows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.terra_shards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.terra_burrow_capabilities ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ferna_furnaces' AND policyname = 'ferna_furnaces_service_all') THEN
    CREATE POLICY ferna_furnaces_service_all ON public.ferna_furnaces FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ferna_shards' AND policyname = 'ferna_shards_service_all') THEN
    CREATE POLICY ferna_shards_service_all ON public.ferna_shards FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'terra_burrows' AND policyname = 'terra_burrows_service_all') THEN
    CREATE POLICY terra_burrows_service_all ON public.terra_burrows FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'terra_shards' AND policyname = 'terra_shards_service_all') THEN
    CREATE POLICY terra_shards_service_all ON public.terra_shards FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'terra_burrow_capabilities' AND policyname = 'terra_burrow_capabilities_service_all') THEN
    CREATE POLICY terra_burrow_capabilities_service_all ON public.terra_burrow_capabilities FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;
