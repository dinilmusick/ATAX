/**
 * MCP Tools for Capability -> Service (api | mcp) -> Account,
 * Code (Scripts | Repositories), Target Environments, Gravity Routing, and Workflows.
 *
 * Never exposes credentials. Pure ES module.
 */
import { buildUnifiedAccounts } from './provider-accounts.mjs';
import { buildCanonicalEnvironmentCatalog } from './service-environment-adapter.mjs';
import { routeCodeExecution } from './code-execution-router.mjs';
import { syncCapabilityBackup } from './capability-tools.mjs';
import {
  composeCapabilityWorkflow,
  planRepositoryOperationExecution,
  storeRepositoryAsset,
} from './repository-assets.mjs';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const text = (description, maxLength = 256) => ({ type: 'string', maxLength, description });

function assertSlug(slug, label = 'slug') {
  if (typeof slug !== 'string' || !SLUG.test(slug) || slug.length > 120) {
    throw new Error(`Invalid ${label}`);
  }
}

async function safeLoadUsageRows(db, principal) {
  if (!db || typeof db.rpc !== 'function') return [];
  try {
    const rows = await db.rpc('atax_mcp_capability_usage_list_v1', { owner_subject_in: principal.id });
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export const codeExecutionTools = [
  tool(
    'atax_capability_service_register',
    'Register or update a Service (type api | mcp) on a Capability, optionally linking an authenticated Account.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Service slug', 120),
        name: text('Service name', 200),
        description: text('Description', 2000),
        service_type: { type: 'string', enum: ['api', 'mcp'] },
        provider_id: text('Optional provider ID', 64),
        transport: text('Transport (https, streamable-http, sse)', 64),
        base_url: text('HTTPS base URL or MCP server URI', 2048),
        supported_features: { type: 'array', maxItems: 50, items: text('Feature key', 80) },
        operations: { type: 'array', maxItems: 100, items: { type: 'object' } },
        environment_ids: { type: 'array', maxItems: 50, items: text('Environment ID', 120) },
        account_alias: text('Optional account alias to link', 48),
        account_id: text('Optional provider account ID', 128),
        auth_reference: text('Vault credential reference (never a raw secret)', 160),
      },
      ['capability', 'slug', 'name', 'service_type']
    ),
    async (a, db, p, ctx) => {
      assertSlug(a.slug, 'service slug');
      const service = await db.rpc('atax_mcp_capability_service_upsert_v1', {
        capability_in: a.capability,
        payload: {
          slug: a.slug,
          name: a.name,
          description: a.description ?? '',
          service_type: a.service_type,
          provider_id: a.provider_id ?? null,
          transport: a.transport ?? (a.service_type === 'mcp' ? 'streamable-http' : 'https'),
          base_url: a.base_url ?? null,
          supported_features: a.supported_features ?? [],
          operations: a.operations ?? [],
          environment_ids: a.environment_ids ?? [],
        },
      });
      let accountLink = null;
      if (a.account_alias && a.provider_id && service?.id) {
        accountLink = await db.rpc('atax_mcp_service_account_link_v1', {
          owner_subject_in: p.id,
          service_id_in: service.id,
          provider_id_in: a.provider_id,
          account_alias_in: a.account_alias,
          account_id_in: a.account_id ?? null,
          auth_reference_in: a.auth_reference ?? null,
        });
      }
      let backupSync = null;
      if (!db?.__isLocalVisualOverlay && ctx?.env) {
        backupSync = await syncCapabilityBackup({ capabilitySlug: String(a.capability), db, principal: p, ctx });
      }
      return { status: 'ok', service, account_link: accountLink, ...(backupSync ? { backup_sync: backupSync } : {}) };
    }
  ),

  tool(
    'atax_capability_services_list',
    'List Capability Services (API and MCP) and normalized execution environment services.',
    'atax:read',
    schema({
      capability: text('Optional capability slug or UUID', 120),
      include_provider_services: { type: 'boolean' },
    }),
    async (a, db) => {
      const registered = await db.rpc('atax_mcp_capability_services_list_v1', {
        capability_in: a.capability ?? null,
      });
      const catalog = a.include_provider_services !== false ? buildCanonicalEnvironmentCatalog() : { services: [], environments: [] };
      return {
        registered_services: Array.isArray(registered) ? registered : [],
        provider_services: catalog.services,
        target_environments: catalog.environments,
      };
    }
  ),

  tool(
    'atax_capability_script_register',
    'Register or update an executable Script on a Capability with language/runtime and ordered Target Environments.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Script slug', 120),
        name: text('Script name', 200),
        description: text('Description', 2000),
        language: text('Language (e.g. python, typescript, bash)', 64),
        runtime: text('Runtime (e.g. python, node, docker)', 64),
        runtime_version: text('Version constraint (e.g. >=3.12)', 64),
        entrypoint: text('Entrypoint file or command', 256),
        source_ref: text('Source reference URI', 512),
        source_content: text('Optional inline script source', 200000),
        dependencies: { type: 'array', maxItems: 100, items: text('Dependency', 120) },
        environment_requirements: { type: 'object' },
        target_environment_ids: { type: 'array', minItems: 1, maxItems: 20, items: text('Target environment ID', 120) },
      },
      ['capability', 'slug', 'name', 'language', 'target_environment_ids']
    ),
    async (a, db, p, ctx) => {
      assertSlug(a.slug, 'script slug');
      const script = await db.rpc('atax_mcp_capability_script_upsert_v1', {
        capability_in: a.capability,
        payload: {
          slug: a.slug,
          name: a.name,
          description: a.description ?? '',
          language: a.language,
          runtime: a.runtime ?? a.language,
          runtime_version: a.runtime_version ?? null,
          entrypoint: a.entrypoint ?? null,
          source_ref: a.source_ref ?? `inline://${a.slug}`,
          source_content: a.source_content ?? null,
          dependencies: a.dependencies ?? [],
          environment_requirements: a.environment_requirements ?? {},
          target_environment_ids: a.target_environment_ids,
        },
      });
      let backupSync = null;
      if (!db?.__isLocalVisualOverlay && ctx?.env) {
        backupSync = await syncCapabilityBackup({ capabilitySlug: String(a.capability), db, principal: p, ctx });
      }
      return { status: 'ok', script, ...(backupSync ? { backup_sync: backupSync } : {}) };
    }
  ),

  tool(
    'atax_capability_repository_register',
    'Register a Repository on a Capability with origin URL metadata, stored backend source asset, and callable operations.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Repository slug', 120),
        name: text('Repository name', 200),
        origin_url: text('Origin repository URL metadata', 1024),
        provider_id: text('Optional VCS provider ID', 64),
        account_alias: text('Optional account alias', 48),
        branch: text('Branch name', 120),
        canonical_revision: text('Commit SHA or revision', 64),
        target_environment_ids: { type: 'array', maxItems: 20, items: text('Target environment ID', 120) },
        files: { type: 'array', maxItems: 200, items: { type: 'object' }, description: 'Repository files to store as backend asset' },
        operations: { type: 'array', maxItems: 50, items: { type: 'object' }, description: 'Callable repository operations' },
      },
      ['capability', 'slug', 'name', 'origin_url']
    ),
    async (a, db, p, ctx) => {
      assertSlug(a.slug, 'repository slug');
      const repo = await db.rpc('atax_mcp_capability_repository_upsert_v1', {
        capability_in: a.capability,
        payload: {
          slug: a.slug,
          name: a.name,
          origin_url: a.origin_url,
          provider_id: a.provider_id ?? null,
          account_alias: a.account_alias ?? null,
          branch: a.branch ?? 'main',
          canonical_revision: a.canonical_revision ?? null,
          target_environment_ids: a.target_environment_ids ?? [],
        },
      });

      let storedAsset = null;
      if (repo?.id && Array.isArray(a.files) && a.files.length > 0) {
        const asset = await storeRepositoryAsset(
          { id: repo.id, originUrl: a.origin_url, revision: a.canonical_revision },
          a.files
        );
        storedAsset = await db.rpc('atax_mcp_repository_asset_store_v1', {
          repository_id_in: repo.id,
          asset_ref_in: asset.assetRef,
          revision_in: asset.revision,
          storage_backend_in: asset.storageBackend,
          content_sha256_in: asset.contentSha256,
          size_bytes_in: asset.sizeBytes,
          files_manifest_in: asset.filesManifest,
          archive_payload_in: asset.archivePayload,
        });
      }

      const registeredOps = [];
      if (repo?.id && Array.isArray(a.operations)) {
        for (const op of a.operations) {
          const savedOp = await db.rpc('atax_mcp_repository_operation_upsert_v1', {
            repository_id_in: repo.id,
            payload: op,
          });
          registeredOps.push(savedOp);
        }
      }

      let backupSync = null;
      if (!db?.__isLocalVisualOverlay && ctx?.env) {
        backupSync = await syncCapabilityBackup({ capabilitySlug: String(a.capability), db, principal: p, ctx });
      }
      return { status: 'ok', repository: repo, stored_asset: storedAsset, operations: registeredOps, ...(backupSync ? { backup_sync: backupSync } : {}) };
    }
  ),

  tool(
    'atax_code_execution_evaluate',
    'Evaluate Capability -> Code -> Target Environment -> Service -> Account -> gravity routing without executing.',
    'atax:read',
    schema(
      {
        code: { type: 'object', description: 'Script or Repository descriptor with targetEnvironments' },
        operation_slug: text('Optional repository operation slug', 120),
        local_runtime_available: { type: 'boolean' },
        local_runtime_authorized: { type: 'boolean' },
        unavailable_environment_ids: { type: 'array', maxItems: 20, items: text('Unavailable environment ID', 120) },
      },
      ['code']
    ),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      return routeCodeExecution({
        code: a.code,
        operationSlug: a.operation_slug ?? null,
        accounts,
        request: {
          ownerSubject: p.id,
          localRuntimeAvailable: a.local_runtime_available,
          localRuntimeAuthorized: a.local_runtime_authorized,
          unavailableEnvironmentIds: a.unavailable_environment_ids,
        },
      });
    }
  ),

  tool(
    'atax_code_execution_run',
    'Route code execution through ordered Target Environments and Service/Account gravity, materialize repository assets if applicable, and persist an execution record.',
    'atax:write',
    schema(
      {
        capability_id: text('Optional capability UUID', 36),
        code: { type: 'object', description: 'Script or Repository descriptor' },
        operation_slug: text('Optional repository operation slug', 120),
        stored_asset: { type: 'object', description: 'Optional stored repository asset for materialization' },
        input: { type: 'object' },
        local_runtime_available: { type: 'boolean' },
        local_runtime_authorized: { type: 'boolean' },
        unavailable_environment_ids: { type: 'array', maxItems: 20, items: text('Unavailable environment ID', 120) },
      },
      ['code']
    ),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const req = {
        ownerSubject: p.id,
        localRuntimeAvailable: a.local_runtime_available,
        localRuntimeAuthorized: a.local_runtime_authorized,
        unavailableEnvironmentIds: a.unavailable_environment_ids,
      };

      let decision;
      let materialized = null;
      if (a.operation_slug && a.code?.originUrl) {
        const plan = await planRepositoryOperationExecution({
          repository: a.code,
          storedAsset: a.stored_asset ?? null,
          operationSlug: a.operation_slug,
          input: a.input ?? {},
          accounts,
          request: req,
        });
        decision = plan.decision;
        materialized = plan.materialized;
      } else {
        decision = routeCodeExecution({
          code: a.code,
          accounts,
          request: req,
        });
      }

      let record = null;
      try {
        record = await db.rpc('atax_mcp_code_execution_record_v1', {
          owner_subject_in: p.id,
          execution_in: {
            capability_id: a.capability_id ?? '',
            code_kind: decision.kind,
            code_id: decision.codeId,
            operation_slug: a.operation_slug ?? null,
            target_environment_id: decision.selected?.environmentId ?? null,
            service_id: decision.selected?.serviceId ?? null,
            provider_id: decision.selected?.account?.providerId ?? null,
            account_alias: decision.selected?.account?.alias ?? null,
            fallback_used: decision.fallbackUsed,
            fallback_chain: decision.fallbackChain,
            status: decision.selected ? 'routed_ready' : 'no_eligible_environment',
            weight: decision.selected?.weight ?? null,
            estimated_usage: {
              unit: decision.selected?.quotaUnit ?? 'units',
              remaining_before: decision.selected?.remainingQuota ?? null,
            },
            evidence: {
              selected: decision.selected ?? null,
              materialized_sha256: materialized?.contentSha256 ?? null,
            },
          },
        });
      } catch {
        // Non-fatal if migration not yet applied
      }

      return {
        decision,
        materialized: materialized
          ? {
              repositoryId: materialized.repositoryId,
              sourceAssetRef: materialized.sourceAssetRef,
              contentSha256: materialized.contentSha256,
              verifiedIntegrity: materialized.verifiedIntegrity,
              targetEnvironmentId: materialized.targetEnvironmentId,
              fileCount: materialized.files.length,
            }
          : null,
        execution_record: record,
      };
    }
  ),

  tool(
    'atax_workflow_compose',
    'Compose and plan a multi-Capability workflow, passing upstream Capability outputs to downstream inputs.',
    'atax:write',
    schema(
      {
        workflow: { type: 'object', description: 'Workflow definition with slug, name, and steps' },
        capabilities: { type: 'array', maxItems: 50, items: { type: 'object' } },
        initial_inputs: { type: 'object' },
        persist: { type: 'boolean' },
      },
      ['workflow']
    ),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const capMap = new Map();
      for (const c of Array.isArray(a.capabilities) ? a.capabilities : []) {
        if (c?.id) capMap.set(c.id, c);
        if (c?.slug) capMap.set(c.slug, c);
      }
      const plan = composeCapabilityWorkflow({
        workflow: a.workflow,
        capabilitiesById: capMap,
        accounts,
        initialInputs: a.initial_inputs ?? {},
        request: { ownerSubject: p.id },
      });

      let saved = null;
      if (a.persist && a.workflow?.slug) {
        try {
          saved = await db.rpc('atax_mcp_workflow_upsert_v1', { payload: a.workflow });
        } catch {}
      }
      return { plan, workflow: saved };
    }
  ),
];
