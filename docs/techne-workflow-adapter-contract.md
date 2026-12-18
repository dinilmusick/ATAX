# Techne Core — Module Node Adapter & Extension Contract (ATAX 3.0)

Techne owns the canonical ATAX 3.0 **Workflow** schema, graph validation, nested Workflow invocation, transitive cycle prevention, bounded execution runtime, and Goal-scoped Workflow Node semantics (`shared/techne-workflow-contract.mjs`, `shared/capability-workflow-contract.mjs`, `tools/atax-mcp/capability-workflow-service.mjs`).

Other ATAX 3.0 modules (**Neura**, **Agora**, **Hydra**, **Ferna**, **Terra**) plug into Techne Workflows through the **Workflow Module Node Adapter Registry** rather than modifying Techne core internals or exposing direct bypass execution routes.

## 1. Canonical Module Categories

`WORKFLOW_MODULE_CATEGORIES`:
- `techne`: Capability operations (`capability_endpoint`), nested saved Workflow invocation (`workflow_invoke`, legacy alias `sub_workflow`), and supported control/data nodes (`branch`, `eval`, `script`).
- `neura`: Brain/context (`brain_context`), Intelligence Spec/model ranking, LLM inference, and composed Brain+LLM Intelligence nodes (registered by Neura module).
- `hydra`: Storage/repository/artifact nodes (`hydra_drive`, `storage_volume`).
- `ferna`: Furnace build/compute/script nodes (`ferna_furnace`).
- `terra`: Burrow runtime/deployment nodes (`terra_burrow`).
- `agora`: Messaging/collaboration nodes (registered by Agora module).

## 2. Adapter Registration Contract (`contractVersion: 1`)

Create or obtain a registry via `createWorkflowNodeAdapterRegistry()` and pass it to `createWorkflowService({ moduleAdapterRegistry })` (or `validateWorkflowDefinition(def, { adapterRegistry })`).

```js
import { createWorkflowNodeAdapterRegistry } from '../shared/techne-workflow-contract.mjs';

const registry = createWorkflowNodeAdapterRegistry();

registry.register({
  contractVersion: 1,
  category: 'neura', // 'techne' | 'neura' | 'hydra' | 'ferna' | 'terra' | 'agora'
  nodeKinds: ['neura_rank', 'neura_infer'],
  operations: {
    neura_rank: ['rank_models'],
    neura_infer: ['complete', 'embed'],
  },
  portSpec: {
    neura_rank: { emits: ['model_selection'], accepts: ['any', 'brain_context'] },
    neura_infer: { emits: ['llm_output'], accepts: ['model_selection', 'brain_context', 'any'] },
  },
  validateNode(node, ctx) {
    // Return { valid: boolean, errors: string[], warnings?: string[] }
    // Validate only real supported operations; never invent unsupported operations.
    return { valid: true, errors: [], warnings: [] };
  },
  async executeNode({
    node,
    nodeInput,
    principal,
    db,
    env,
    fetcher,
    context,
    signal,     // AbortSignal — honor cancellation!
    invokeTool, // Internal server-side tool invoker
    confirmed,  // Explicit side-effect confirmation flag
  }) {
    // Execute node server-side and return JSON-serializable output.
    // Techne automatically applies secret redaction and bounded checkpoints.
  },
});
```

## 3. Required Adapter Guarantees

1. **No Raw Secrets**: Adapters must never require or return raw credentials; Techne enforces `containsEmbeddedCredentials` at validation time and `redactSecretFields` on outputs/checkpoints.
2. **Respect `signal` (`AbortSignal`)**: Adapters performing async I/O must check `signal.aborted` and propagate cancellation cleanly so parent failure or `cancelWorkflowRun` halts downstream work.
3. **Side-Effect Confirmation & Authorization**: Modules performing external writes (e.g., Agora messaging, Terra deploy) must enforce principal authorization, account routing, idempotency, and `confirmed` gating when required.
4. **No Direct Execution Bypass**: Capabilities and module operations execute through Techne Workflow graphs (`atax_workflow_compose` → `atax_workflow_execute`), never via isolated direct capability bypasses.
5. **Cycle-Free Nested Workflows**: Workflows invoking other Workflows via `workflow_invoke` (or legacy `sub_workflow`) are validated transitively across the full dependency graph at compose, edit, save, and execution time against current revisions.
