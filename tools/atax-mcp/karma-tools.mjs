/**
 * Karma Engine — Stock ATAX Capability Tools (karma.v1)
 *
 * Exposes the unified Karma execution interface for Techne Workflows and
 * ATAX MCP internal capability dispatch:
 *   - atax_karma_execute
 *   - atax_karma_get
 *   - atax_karma_logs
 *   - atax_karma_cancel
 *   - atax_karma_collect
 *   - atax_karma_capabilities
 */

import {
  KARMA_CONTRACT_VERSION,
  KARMA_WORKLOAD_KIND_LIST,
  KarmaError,
  redactKarmaSecrets,
} from '../../shared/karma/index.mjs';
import { createAtaxKarmaService } from './karma-service.mjs';

export const KARMA_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'atax_karma_execute',
    description:
      'Execute a workload through the unified Karma Engine (Gravity selects provider/resource placement; Karma executes via capability-qualified adapters and returns a normalized receipt).',
    scope: 'atax:write',
    inputSchema: {
      type: 'object',
      required: ['workload'],
      properties: {
        workload: {
          type: 'object',
          required: ['kind'],
          properties: {
            kind: { type: 'string', enum: [...KARMA_WORKLOAD_KIND_LIST] },
            source: { type: 'object' },
            runtime: { type: 'string' },
            entrypoint: { type: 'string' },
            command: { type: 'string' },
            args: { type: 'array', items: { type: 'string' } },
            cwd: { type: 'string' },
            deployment: { type: 'object' },
          },
        },
        requirements: { type: 'object' },
        env: { type: 'object', additionalProperties: { type: 'string' } },
        secretRefs: {
          type: 'array',
          items: {
            type: 'object',
            required: ['envVar', 'provider', 'alias'],
            properties: {
              envVar: { type: 'string' },
              provider: { type: 'string' },
              alias: { type: 'string' },
              field: { type: 'string' },
            },
          },
        },
        policy: { type: 'object' },
        correlation: { type: 'object' },
      },
    },
  },
  {
    name: 'atax_karma_get',
    description: 'Inspect the current normalized status and receipt of a Karma execution.',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      required: ['executionId'],
      properties: {
        executionId: { type: 'string' },
      },
    },
  },
  {
    name: 'atax_karma_logs',
    description: 'Fetch secret-redacted logs for a Karma execution (or stored output previews if the adapter does not support live log streaming).',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      required: ['executionId'],
      properties: {
        executionId: { type: 'string' },
        cursor: { type: ['string', 'number'] },
        limit: { type: 'number' },
        stream: { type: 'string', enum: ['all', 'stdout', 'stderr'] },
      },
    },
  },
  {
    name: 'atax_karma_cancel',
    description: 'Cancel an active Karma execution and reconcile provider/local cancellation state.',
    scope: 'atax:write',
    inputSchema: {
      type: 'object',
      required: ['executionId'],
      properties: {
        executionId: { type: 'string' },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'atax_karma_collect',
    description: 'Collect normalized outputs, structured results, and SHA-256 verified artifacts for a Karma execution.',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      required: ['executionId'],
      properties: {
        executionId: { type: 'string' },
      },
    },
  },
  {
    name: 'atax_karma_capabilities',
    description: 'List all registered Karma adapter families, providers, supported workload kinds, and supported lifecycle operations.',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
]);

export const KARMA_TOOL_NAMES = Object.freeze(KARMA_TOOL_DEFINITIONS.map((t) => t.name));

const SERVICE_CACHE = new WeakMap();

export function getOrCreateKarmaService(env = {}, options = {}) {
  if (options.service) return options.service;
  if (env && typeof env === 'object' && !options.forceNew) {
    const existing = SERVICE_CACHE.get(env);
    if (existing) return existing;
    const created = createAtaxKarmaService({ env, ...options });
    SERVICE_CACHE.set(env, created);
    return created;
  }
  return createAtaxKarmaService({ env, ...options });
}

export async function handleKarmaTool(toolName, args = {}, { env = {}, principal = null, fetcher = globalThis.fetch, service = null } = {}) {
  const karma = getOrCreateKarmaService(env, { principal, fetcher, service });
  const ownerId = principal?.userId || principal?.subject || env?.MCP_OWNER_SUBJECT || null;
  const tenantId = principal?.tenantId || null;
  const context = { principal, ownerId, tenantId };

  try {
    switch (toolName) {
      case 'atax_karma_execute': {
        const receipt = await karma.execute(args, context);
        return { ok: true, contractVersion: KARMA_CONTRACT_VERSION, receipt };
      }
      case 'atax_karma_get': {
        const executionId = String(args?.executionId || args?.execution_id || '').trim();
        if (!executionId) throw new KarmaError('KARMA_VALIDATION_ERROR', 'executionId is required.', { status: 400 });
        const receipt = await karma.get(executionId, context);
        return { ok: true, contractVersion: KARMA_CONTRACT_VERSION, receipt };
      }
      case 'atax_karma_logs': {
        const executionId = String(args?.executionId || args?.execution_id || '').trim();
        if (!executionId) throw new KarmaError('KARMA_VALIDATION_ERROR', 'executionId is required.', { status: 400 });
        const page = await karma.logs(executionId, {
          cursor: args?.cursor ?? null,
          limit: args?.limit,
          stream: args?.stream,
        }, context);
        return { ok: true, contractVersion: KARMA_CONTRACT_VERSION, ...page };
      }
      case 'atax_karma_cancel': {
        const executionId = String(args?.executionId || args?.execution_id || '').trim();
        if (!executionId) throw new KarmaError('KARMA_VALIDATION_ERROR', 'executionId is required.', { status: 400 });
        const result = await karma.cancel(executionId, args?.reason || 'Cancelled by caller', context);
        return { ok: true, contractVersion: KARMA_CONTRACT_VERSION, ...result };
      }
      case 'atax_karma_collect': {
        const executionId = String(args?.executionId || args?.execution_id || '').trim();
        if (!executionId) throw new KarmaError('KARMA_VALIDATION_ERROR', 'executionId is required.', { status: 400 });
        const result = await karma.collect(executionId, context);
        return { ok: true, contractVersion: KARMA_CONTRACT_VERSION, ...result };
      }
      case 'atax_karma_capabilities': {
        return { ok: true, ...karma.listCapabilities() };
      }
      default:
        throw new KarmaError('KARMA_UNKNOWN_TOOL', `Unknown Karma tool: "${toolName}".`, { status: 404 });
    }
  } catch (err) {
    return redactKarmaSecrets({
      ok: false,
      contractVersion: KARMA_CONTRACT_VERSION,
      error: {
        code: err?.code || 'KARMA_TOOL_ERROR',
        message: err?.message || String(err),
        status: err?.status || 500,
        retryable: Boolean(err?.retryable),
        ...(err?.details ? { details: err.details } : {}),
      },
    });
  }
}
