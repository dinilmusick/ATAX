import { createSettingsControlPlane, dispatchSettingsRequest, jsonHeaders } from './server/settingsControlPlane.ts';
import {
  createHumanTaskWorkspaceService,
  dispatchHumanTaskRequest,
} from './server/humanTaskWorkspace.ts';
import { createSubstrateService } from './server/supabaseSubstrate.ts';
import { inspectSupabaseConnection } from './server/supabaseVault.ts';
import { handleConsentApi, renderConsentPage } from './server/oauthConsent.ts';
import {
  hydrateVisualStateFromSupabase,
  persistVisualStateToSupabase,
} from './server/visualStateSync.ts';
import { createHandler as createMcpHandler } from './tools/atax-mcp/worker.mjs';
import {
  addWorkflowAspectNode,
  addWorkflowCapabilityNode,
  addWorkflowSubWorkflowNode,
  createCapabilityInStore,
  createWorkflow,
  deleteCapabilityFromStore,
  deleteWorkflow,
  deleteWorkflowAspectNode,
  deleteWorkflowCapabilityNode,
  deleteWorkflowSubWorkflowNode,
  getVisualState,
  getWorkflowGraph,
  listWorkflows,
  mergeCapabilitiesWithStore,
  setVisualState,
  updateCapabilityInStore,
  updateWorkflow,
} from './tools/atax-mcp/visual-store.mjs';

function json(value: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...jsonHeaders(), ...extraHeaders },
  });
}

async function substrateResponse(path: string, env: Record<string, unknown>) {
  const service = createSubstrateService(env as Record<string, string | undefined>);
  try {
    if (path === '/api/substrate/systems') return json(await service.getSystemsGraph());
    if (path === '/api/substrate/visions-goals') return json(await service.getVisionsGoalsGraph());
    const taskWorkspaceRoute = /^\/api\/substrate\/tasks\/([^/]+)\/workspace$/i.exec(path);
    if (taskWorkspaceRoute) {
      return json(await service.getTaskWorkspace(decodeURIComponent(taskWorkspaceRoute[1])));
    }
    if (path === '/api/substrate/worksockets') return json(await service.getWorkSockets());
    const suitabilityRoute = /^\/api\/substrate\/worksockets\/([0-9a-f-]{36})\/suitability$/i.exec(path);
    if (suitabilityRoute) return json(await service.getWorkSocketSuitability(suitabilityRoute[1]));
    if (path === '/api/substrate/skills') return json(await service.getSkillsCatalog());
    if (path === '/api/substrate/capabilities') return json(await service.getCapabilitiesCatalog());
    return json({ error: 'Not found' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Supabase substrate unavailable.';
    const status =
      message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY')
        ? 503
        : 502;
    return json({ error: message }, status);
  }
}

type SettingsFactory = (env: Record<string, string | undefined>) => ReturnType<typeof createSettingsControlPlane>;

export function createDashboardWorker(
  settingsFactory: SettingsFactory = (env) => createSettingsControlPlane(env)
) {
  const mcpHandler = createMcpHandler();

  return {
    async fetch(request: Request, env: Record<string, unknown> = {}, ctx?: unknown) {
      const url = new URL(request.url);

      if (
        url.pathname === '/mcp' ||
        url.pathname === '/socket' ||
        url.pathname === '/.well-known/oauth-protected-resource' ||
        url.pathname === '/.well-known/oauth-protected-resource/mcp' ||
        url.pathname === '/.well-known/oauth-authorization-server' ||
        url.pathname === '/.well-known/oauth-authorization-server/mcp' ||
        url.pathname === '/.well-known/openid-configuration'
      ) {
        const typedEnv = env as Record<string, string | undefined>;
        if (url.pathname === '/mcp') {
          await hydrateVisualStateFromSupabase(typedEnv);
        }
        const beforeUpdatedAt = getVisualState().updatedAt;
        const response = await mcpHandler(request, env, ctx);
        if (url.pathname === '/mcp' && getVisualState().updatedAt !== beforeUpdatedAt) {
          await persistVisualStateToSupabase(typedEnv);
        }
        return response;
      }

      if (url.pathname === '/health') {
        const conn = inspectSupabaseConnection(env as Record<string, string | undefined>);
        return json({
          service: 'atax',
          version: '1.1.0',
          status: 'ok',
          transports: ['dashboard', 'mcp', 'socket'],
          databaseTransport: conn.configured ? 'supabase-data-api' : 'unconfigured',
          supabaseHost: conn.hostLabel,
          settings: { routes: true, authentication: 'instance-passkey' },
        });
      }

      if (url.pathname === '/oauth/consent') {
        return renderConsentPage(env);
      }

      if (url.pathname === '/api/oauth/consent') {
        const result = await handleConsentApi(request, env);
        return json(result.body, result.status);
      }

      if (url.pathname.startsWith('/api/settings/')) {
        const controller = settingsFactory(env as Record<string, string | undefined>);
        const result = await dispatchSettingsRequest(request, controller);
        if (!result) return json({ error: 'Not found' }, 404);
        const extraHeaders = result.headers ? Object.fromEntries(result.headers.entries()) : {};
        return json(result.body, result.status, extraHeaders);
      }

      if (url.pathname === '/api/substrate/visual-state') {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateVisualStateFromSupabase(typedEnv);
        if (request.method === 'POST') {
          try {
            const body = await request.json();
            const updated = setVisualState(body);
            await persistVisualStateToSupabase(typedEnv);
            return json(updated);
          } catch {
            return json({ error: 'Invalid visual state' }, 400);
          }
        }
        return json(getVisualState());
      }

      if (url.pathname.startsWith('/api/substrate/human-tasks/')) {
        const service = createHumanTaskWorkspaceService(env as Record<string, string | undefined>);
        const result = await dispatchHumanTaskRequest(request, service);
        if (!result) return json({ error: 'Not found' }, 404);
        return json(result.body, result.status);
      }

      if (url.pathname === '/api/substrate/capabilities' || url.pathname.startsWith('/api/substrate/capabilities/')) {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateVisualStateFromSupabase(typedEnv);
        if (url.pathname === '/api/substrate/capabilities' && request.method === 'GET') {
          try {
            const service = createSubstrateService(typedEnv);
            const base = await service.getCapabilitiesCatalog();
            return json({
              capabilities: mergeCapabilitiesWithStore(base.capabilities || []),
              fetchedAt: base.fetchedAt || new Date().toISOString(),
            });
          } catch {
            return json({
              capabilities: mergeCapabilitiesWithStore([]),
              fetchedAt: new Date().toISOString(),
            });
          }
        }
        if (url.pathname === '/api/substrate/capabilities' && request.method === 'POST') {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
              return json({ error: 'Capability name is required.' }, 400);
            }
            const capability = createCapabilityInStore(body);
            await persistVisualStateToSupabase(typedEnv);
            return json({ capability }, 201);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to create capability.' }, 400);
          }
        }
        const capIdMatch = /^\/api\/substrate\/capabilities\/([^/]+)$/.exec(url.pathname);
        if (capIdMatch && request.method === 'PUT') {
          try {
            const id = decodeURIComponent(capIdMatch[1]);
            const body = (await request.json()) as Record<string, unknown>;
            const capability = updateCapabilityInStore(id, body);
            await persistVisualStateToSupabase(typedEnv);
            return json({ capability });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to update capability.' }, 400);
          }
        }
        if (capIdMatch && request.method === 'DELETE') {
          try {
            const id = decodeURIComponent(capIdMatch[1]);
            const result = deleteCapabilityFromStore(id);
            await persistVisualStateToSupabase(typedEnv);
            return json(result);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete capability.' }, 400);
          }
        }
      }

      if (url.pathname === '/api/substrate/workflows' || url.pathname.startsWith('/api/substrate/workflows/')) {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateVisualStateFromSupabase(typedEnv);
        if (url.pathname === '/api/substrate/workflows' && request.method === 'GET') {
          const workflows = listWorkflows();
          return json({ workflows, count: workflows.length });
        }
        if (url.pathname === '/api/substrate/workflows' && request.method === 'POST') {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            const workflow = createWorkflow(body);
            await persistVisualStateToSupabase(typedEnv);
            return json({ workflow }, 201);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to create workflow.' }, 400);
          }
        }
        const wfNodesMatch = /^\/api\/substrate\/workflows\/([^/]+)\/nodes$/.exec(url.pathname);
        if (wfNodesMatch && request.method === 'POST') {
          try {
            const workflowId = decodeURIComponent(wfNodesMatch[1]);
            const body = (await request.json()) as Record<string, unknown>;
            const nodeKind = String(body.nodeKind || body.kind || 'capability');
            if (nodeKind === 'capability') {
              const node = addWorkflowCapabilityNode({ ...body, workflowId });
              await persistVisualStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            if (nodeKind === 'aspect') {
              const node = addWorkflowAspectNode({ ...body, workflowId });
              await persistVisualStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            if (nodeKind === 'sub_workflow') {
              const node = addWorkflowSubWorkflowNode({ ...body, workflowId });
              await persistVisualStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            return json({ error: `Unsupported workflow nodeKind: ${nodeKind}` }, 400);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to add workflow node.' }, 400);
          }
        }
        const wfNodeDelMatch = /^\/api\/substrate\/workflows\/([^/]+)\/nodes\/([^/]+)$/.exec(url.pathname);
        if (wfNodeDelMatch && request.method === 'DELETE') {
          try {
            const workflowId = decodeURIComponent(wfNodeDelMatch[1]);
            const nodeId = decodeURIComponent(wfNodeDelMatch[2]);
            const graph = getWorkflowGraph(workflowId);
            if (graph.capabilityNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowCapabilityNode(nodeId);
              await persistVisualStateToSupabase(typedEnv);
              return json(result);
            }
            if (graph.aspectNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowAspectNode(nodeId);
              await persistVisualStateToSupabase(typedEnv);
              return json(result);
            }
            if (graph.subWorkflowNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowSubWorkflowNode(nodeId);
              await persistVisualStateToSupabase(typedEnv);
              return json(result);
            }
            return json({ error: `Workflow node not found: ${nodeId}` }, 404);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete workflow node.' }, 400);
          }
        }
        const wfIdMatch = /^\/api\/substrate\/workflows\/([^/]+)$/.exec(url.pathname);
        if (wfIdMatch && request.method === 'GET') {
          try {
            return json(getWorkflowGraph(decodeURIComponent(wfIdMatch[1])));
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Workflow not found.' }, 404);
          }
        }
        if (wfIdMatch && request.method === 'PUT') {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            const workflow = updateWorkflow(decodeURIComponent(wfIdMatch[1]), body);
            await persistVisualStateToSupabase(typedEnv);
            return json({ workflow });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to update workflow.' }, 400);
          }
        }
        if (wfIdMatch && request.method === 'DELETE') {
          try {
            const result = deleteWorkflow(decodeURIComponent(wfIdMatch[1]));
            await persistVisualStateToSupabase(typedEnv);
            return json(result);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete workflow.' }, 400);
          }
        }
      }

      if (url.pathname.startsWith('/api/')) {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
        return substrateResponse(url.pathname, env);
      }

      const assets = env.ASSETS as { fetch: (req: Request) => Promise<Response> } | undefined;
      if (!assets) return json({ error: 'Static asset binding unavailable' }, 500);
      return assets.fetch(request);
    },
  };
}

export default createDashboardWorker();
