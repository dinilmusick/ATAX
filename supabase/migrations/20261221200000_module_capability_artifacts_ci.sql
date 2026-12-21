-- ATAX 3.0 Thin-Orchestrator CI & Module Capability Artifacts Migration
--
-- Establishes:
--   1. `public.capability_artifacts` — canonical storage for capability artifacts
--      (skills, scripts, CI workflow YAML files for CircleCI/Semaphore/Buildkite/etc.,
--      configs, and templates) so the Cloudflare Worker acts solely as a thin
--      orchestrator that selects an artifact, renders variables, and dispatches
--      it to external non-repo CI, cloud compute sandboxes, or ATAX remote workers.
--   2. First-class module capabilities (`module-hydra`, `module-ferna`,
--      `module-terra`, `module-neura`, `module-agora`, `module-techne`) following
--      the canonical Capabilities convention.
--   3. Seeded non-repo CI workflow YAML artifacts for Hydra sync/mirror,
--      Terra Burrow non-GitHub CI deployments, and Ferna cloud-sandbox endpoint
--      parity testing.

BEGIN;

CREATE TABLE IF NOT EXISTS public.capability_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capability_id uuid NOT NULL REFERENCES public.capabilities(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  artifact_kind text NOT NULL CHECK (
    artifact_kind IN ('skill', 'script', 'ci_workflow_yaml', 'config', 'template')
  ),
  ci_provider text NULL,
  file_path text NULL,
  media_type text NOT NULL DEFAULT 'text/yaml',
  content text NOT NULL,
  variables_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_sha256 text NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (capability_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_capability_artifacts_cap
  ON public.capability_artifacts (capability_id);
CREATE INDEX IF NOT EXISTS idx_capability_artifacts_kind
  ON public.capability_artifacts (artifact_kind);
CREATE INDEX IF NOT EXISTS idx_capability_artifacts_ci_provider
  ON public.capability_artifacts (ci_provider)
  WHERE ci_provider IS NOT NULL;

ALTER TABLE public.capability_artifacts ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_artifact_upsert_v1(
  capability_in text,
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cap_id uuid;
  v_row public.capability_artifacts%ROWTYPE;
BEGIN
  SELECT id INTO v_cap_id
  FROM public.capabilities
  WHERE slug = capability_in OR id::text = capability_in
  LIMIT 1;

  IF v_cap_id IS NULL THEN
    RAISE EXCEPTION 'Capability not found: %', capability_in;
  END IF;

  INSERT INTO public.capability_artifacts (
    capability_id,
    slug,
    name,
    description,
    artifact_kind,
    ci_provider,
    file_path,
    media_type,
    content,
    variables_schema,
    content_sha256,
    status,
    metadata
  ) VALUES (
    v_cap_id,
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(payload->>'description', ''),
    COALESCE(NULLIF(payload->>'artifact_kind', ''), 'ci_workflow_yaml'),
    NULLIF(payload->>'ci_provider', ''),
    NULLIF(payload->>'file_path', ''),
    COALESCE(NULLIF(payload->>'media_type', ''), 'text/yaml'),
    COALESCE(payload->>'content', ''),
    COALESCE(payload->'variables_schema', '{}'::jsonb),
    NULLIF(payload->>'content_sha256', ''),
    COALESCE(NULLIF(payload->>'status', ''), 'active'),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (capability_id, slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    artifact_kind = EXCLUDED.artifact_kind,
    ci_provider = EXCLUDED.ci_provider,
    file_path = EXCLUDED.file_path,
    media_type = EXCLUDED.media_type,
    content = EXCLUDED.content,
    variables_schema = EXCLUDED.variables_schema,
    content_sha256 = EXCLUDED.content_sha256,
    status = EXCLUDED.status,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_artifacts_list_v1(
  capability_in text DEFAULT NULL,
  artifact_kind_in text DEFAULT NULL,
  ci_provider_in text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cap_id uuid;
  v_result jsonb;
BEGIN
  IF capability_in IS NOT NULL AND length(trim(capability_in)) > 0 THEN
    SELECT id INTO v_cap_id
    FROM public.capabilities
    WHERE slug = capability_in OR id::text = capability_in
    LIMIT 1;

    IF v_cap_id IS NULL THEN
      RETURN '[]'::jsonb;
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.updated_at DESC), '[]'::jsonb)
  INTO v_result
  FROM public.capability_artifacts a
  WHERE (v_cap_id IS NULL OR a.capability_id = v_cap_id)
    AND (artifact_kind_in IS NULL OR a.artifact_kind = artifact_kind_in)
    AND (ci_provider_in IS NULL OR a.ci_provider = ci_provider_in)
    AND a.status <> 'archived';

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_artifact_get_v1(
  capability_in text,
  slug_in text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.capability_artifacts%ROWTYPE;
BEGIN
  SELECT a.* INTO v_row
  FROM public.capability_artifacts a
  JOIN public.capabilities c ON c.id = a.capability_id
  WHERE (c.slug = capability_in OR c.id::text = capability_in)
    AND a.slug = slug_in
  LIMIT 1;

  IF v_row.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_artifact_upsert_v1(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_artifact_upsert_v1(text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_artifacts_list_v1(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_artifacts_list_v1(text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_artifact_get_v1(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_artifact_get_v1(text, text) TO service_role;

INSERT INTO public.capabilities (slug, name, description, status, metadata)
VALUES
  (
    'module-hydra',
    'Hydra Module Capability',
    'Hydrive unified storage, repository discovery, GitLab mirroring, and B2 backup artifacts (skills, scripts, non-repo CI YAML workflows).',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'hydra', 'preferred_ci_providers', jsonb_build_array('circleci', 'semaphore', 'buildkite', 'appveyor'))
  ),
  (
    'module-ferna',
    'Ferna Module Capability',
    'Furnace build, cloud sandbox execution (Daytona, E2B, Modal, Blaxel), and endpoint parity verification artifacts.',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'ferna', 'forbid_codespaces_endpoint_testing', true)
  ),
  (
    'module-terra',
    'Terra Module Capability',
    'Burrow deployment, runtime verification, and non-GitHub CI deployment workflow artifacts.',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'terra', 'forbid_github_ci', true, 'preferred_ci_providers', jsonb_build_array('circleci', 'semaphore', 'buildkite', 'appveyor'))
  ),
  (
    'module-neura',
    'Neura Module Capability',
    'Working Brain memory, intelligence specs, model routing, and inference artifacts.',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'neura')
  ),
  (
    'module-agora',
    'Agora Module Capability',
    'Messaging, approval cards, and collaboration workflow artifacts.',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'agora')
  ),
  (
    'module-techne',
    'Techne Module Capability',
    'Workflow orchestration, capability registry, and thin-orchestrator CI dispatch artifacts.',
    'active',
    jsonb_build_object('is_module_capability', true, 'module', 'techne')
  )
ON CONFLICT (slug) DO UPDATE SET
  description = EXCLUDED.description,
  metadata = COALESCE(public.capabilities.metadata, '{}'::jsonb) || EXCLUDED.metadata,
  updated_at = now();

SELECT public.atax_mcp_capability_artifact_upsert_v1(
  'module-hydra',
  jsonb_build_object(
    'slug', 'hydra-sync-mirror-circleci',
    'name', 'Hydra Sync & Mirror (CircleCI)',
    'description', 'Non-repo CircleCI workflow that performs Hydrive repository discovery, GitLab bare mirroring, and B2 backup outside the Cloudflare Worker.',
    'artifact_kind', 'ci_workflow_yaml',
    'ci_provider', 'circleci',
    'file_path', '.circleci/hydra-sync-mirror.yml',
    'media_type', 'text/yaml',
    'variables_schema', jsonb_build_object(
      'type', 'object',
      'properties', jsonb_build_object(
        'DRIVE_ID', jsonb_build_object('type', 'string'),
        'GITHUB_ACCOUNT', jsonb_build_object('type', 'string'),
        'GITLAB_ACCOUNT', jsonb_build_object('type', 'string'),
        'TARGET_REPOSITORY', jsonb_build_object('type', 'string'),
        'MAX_REPOS', jsonb_build_object('type', 'integer')
      )
    ),
    'metadata', jsonb_build_object('non_repo_ci', true, 'orchestrator_mode', 'thin_worker_external_ci', 'module', 'hydra'),
    'content', E'version: 2.1\nparameters:\n  drive_id:\n    type: string\n    default: "{{DRIVE_ID}}"\n  target_repository:\n    type: string\n    default: "{{TARGET_REPOSITORY}}"\n  max_repos:\n    type: integer\n    default: {{MAX_REPOS}}\njobs:\n  hydra-sync-mirror:\n    docker:\n      - image: cimg/python:3.12\n    steps:\n      - checkout\n      - run:\n          name: Run Hydrive Discovery and GitLab Mirror Sync\n          command: |\n            python3 scripts/hydra-gitlab-mirror.py \\\n              --drive-id "<< pipeline.parameters.drive_id >>" \\\n              --repository "<< pipeline.parameters.target_repository >>" \\\n              --max-repos "<< pipeline.parameters.max_repos >>"\nworkflows:\n  hydra-sync:\n    jobs:\n      - hydra-sync-mirror\n'
  )
);

SELECT public.atax_mcp_capability_artifact_upsert_v1(
  'module-hydra',
  jsonb_build_object(
    'slug', 'hydra-sync-mirror-semaphore',
    'name', 'Hydra Sync & Mirror (Semaphore)',
    'description', 'Non-repo Semaphore CI pipeline that performs Hydrive repository discovery, GitLab mirroring, and B2 backup outside the Cloudflare Worker.',
    'artifact_kind', 'ci_workflow_yaml',
    'ci_provider', 'semaphore',
    'file_path', '.semaphore/hydra-sync-mirror.yml',
    'media_type', 'text/yaml',
    'variables_schema', jsonb_build_object(
      'type', 'object',
      'properties', jsonb_build_object(
        'DRIVE_ID', jsonb_build_object('type', 'string'),
        'TARGET_REPOSITORY', jsonb_build_object('type', 'string'),
        'MAX_REPOS', jsonb_build_object('type', 'integer')
      )
    ),
    'metadata', jsonb_build_object('non_repo_ci', true, 'orchestrator_mode', 'thin_worker_external_ci', 'module', 'hydra'),
    'content', E'version: v1.0\nname: Hydra Sync & Mirror\nagent:\n  machine:\n    type: e1-standard-2\n    os_image: ubuntu2204\nblocks:\n  - name: Hydrive Mirror Sync\n    task:\n      env_vars:\n        - name: HYDRA_DRIVE_ID\n          value: "{{DRIVE_ID}}"\n        - name: HYDRA_TARGET_REPOSITORY\n          value: "{{TARGET_REPOSITORY}}"\n        - name: HYDRA_MAX_REPOS\n          value: "{{MAX_REPOS}}"\n      jobs:\n        - name: Mirror Repositories\n          commands:\n            - checkout\n            - python3 scripts/hydra-gitlab-mirror.py --drive-id "$HYDRA_DRIVE_ID" --repository "$HYDRA_TARGET_REPOSITORY" --max-repos "$HYDRA_MAX_REPOS"\n'
  )
);

SELECT public.atax_mcp_capability_artifact_upsert_v1(
  'module-terra',
  jsonb_build_object(
    'slug', 'terra-burrow-deploy-circleci',
    'name', 'Terra Burrow Deploy (CircleCI — Non-GitHub CI)',
    'description', 'Deploys a Terra Burrow application via CircleCI (GitHub Actions CI is explicitly forbidden for Burrow deployments).',
    'artifact_kind', 'ci_workflow_yaml',
    'ci_provider', 'circleci',
    'file_path', '.circleci/terra-burrow-deploy.yml',
    'media_type', 'text/yaml',
    'metadata', jsonb_build_object('non_repo_ci', true, 'forbid_github_ci', true, 'workload_type', 'burrow_deploy', 'module', 'terra'),
    'content', E'version: 2.1\njobs:\n  terra-burrow-deploy:\n    docker:\n      - image: cimg/node:20.18\n    environment:\n      TERRA_BURROW_ID: "{{BURROW_ID}}"\n      TERRA_BURROW_NAME: "{{BURROW_NAME}}"\n      TERRA_TARGET_PROVIDER: "{{TARGET_PROVIDER}}"\n    steps:\n      - checkout\n      - run:\n          name: Build Burrow\n          command: "{{BUILD_COMMAND}}"\n      - run:\n          name: Deploy Burrow\n          command: "{{DEPLOY_COMMAND}}"\nworkflows:\n  burrow-deploy:\n    jobs:\n      - terra-burrow-deploy\n'
  )
);

SELECT public.atax_mcp_capability_artifact_upsert_v1(
  'module-terra',
  jsonb_build_object(
    'slug', 'terra-burrow-deploy-semaphore',
    'name', 'Terra Burrow Deploy (Semaphore — Non-GitHub CI)',
    'description', 'Deploys a Terra Burrow application via Semaphore CI (GitHub Actions CI is explicitly forbidden for Burrow deployments).',
    'artifact_kind', 'ci_workflow_yaml',
    'ci_provider', 'semaphore',
    'file_path', '.semaphore/terra-burrow-deploy.yml',
    'media_type', 'text/yaml',
    'metadata', jsonb_build_object('non_repo_ci', true, 'forbid_github_ci', true, 'workload_type', 'burrow_deploy', 'module', 'terra'),
    'content', E'version: v1.0\nname: Terra Burrow Deploy\nagent:\n  machine:\n    type: e1-standard-2\n    os_image: ubuntu2204\nblocks:\n  - name: Build and Deploy Burrow\n    task:\n      env_vars:\n        - name: TERRA_BURROW_ID\n          value: "{{BURROW_ID}}"\n        - name: TERRA_BURROW_NAME\n          value: "{{BURROW_NAME}}"\n        - name: TERRA_TARGET_PROVIDER\n          value: "{{TARGET_PROVIDER}}"\n      jobs:\n        - name: Deploy\n          commands:\n            - checkout\n            - "{{BUILD_COMMAND}}"\n            - "{{DEPLOY_COMMAND}}"\n'
  )
);

SELECT public.atax_mcp_capability_artifact_upsert_v1(
  'module-ferna',
  jsonb_build_object(
    'slug', 'ferna-endpoint-parity-cloud-sandbox',
    'name', 'Ferna Endpoint Parity Verification (Daytona / Cloud Sandbox)',
    'description', 'Runs application endpoint parity tests inside a configured cloud compute sandbox (Daytona, E2B, Modal, Blaxel) or ATAX remote worker. GitHub Codespaces are strictly forbidden for endpoint testing.',
    'artifact_kind', 'script',
    'ci_provider', 'daytona',
    'file_path', 'scripts/ferna-endpoint-parity.mjs',
    'media_type', 'application/javascript',
    'metadata', jsonb_build_object('execution_plane', 'cloud_compute_sandbox', 'allowed_providers', jsonb_build_array('daytona', 'e2b', 'modal', 'blaxel', 'atax_remote_worker'), 'forbid_github_codespaces', true, 'module', 'ferna'),
    'content', E'#!/usr/bin/env node\nconst baseUrl = String(process.env.BASE_URL || "{{BASE_URL}}").replace(/\\/+$/, "");\nconst endpoints = JSON.parse(process.env.ENDPOINTS_JSON || '\''{{ENDPOINTS_JSON}}'\'' || "[]");\nlet failed = 0;\nfor (const ep of endpoints) {\n  const url = baseUrl + (ep.path || "/");\n  const res = await fetch(url, { method: ep.method || "GET", headers: ep.headers || {}, body: ep.body ? JSON.stringify(ep.body) : undefined });\n  const ok = ep.expectedStatus ? res.status === ep.expectedStatus : res.ok;\n  console.log(JSON.stringify({ url, status: res.status, ok }));\n  if (!ok) failed += 1;\n}\nif (failed > 0) process.exit(1);\n'
  )
);

COMMIT;
