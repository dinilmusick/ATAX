# ATAX Remote + Techne Canonical Integration Architecture

This document records the reconciled canonical interfaces uniting all four ATAX Remote & Techne upgrade workstreams:

```text
MCP Client
  -> Cloudflare ATAX MCP (thin authenticated entry point: `atax_workflow`)
    -> Techne Workflow Engine (`capability-workflow-service.mjs`, `remote-workflow-adapter.mjs`)
      -> Selected Remote Worker (existing `/api/local-workers/dispatches/*` transport; explicit `workerId`, zero silent fallback)
        -> Local Workflow Runtime (`local-runtime-bootstrap.mjs`, `local-workflow-runtime.mjs`, `local-capability-registry.mjs`, `local-vault.mjs`)
          -> Appium Automation Engine (`shared/appium-automation/*`)
            -> Operating System (macOS Mac2, Linux AT-SPI2, Android UiAutomator2, iOS XCUITest)
```

## Canonical Contracts & Modules

1. **Unified Appium Automation (`shared/appium-automation/*`)**
   - Common operation contract (`discover_apps`, `launch_app`, `terminate_app`, `create_session`, `terminate_session`, `inspect_ui`, `find_elements`, `click_element`, `input_text`, `scroll`, `swipe`, `wait_for`, `screenshot`, `read_properties`, `handle_dialog`, `navigate`, `permission_status`).
   - Loopback-only / HTTPS+Bearer server lifecycle (`AppiumServerLifecycle`), session ownership & TTL (`AppiumSessionManager`), isolated driver adapters (`AndroidUiAutomator2Adapter`, `IosXCUITestAdapter`, `MacOSMac2Adapter`, `LinuxAtSpiAdapter`), and temporary `legacy-android-adapter.mjs` compatibility bridge.

2. **Remote-Local Runtime & Encrypted Vault (`atax-remote-macos/runtime/*`, `atax-remote-linux/runtime/*`)**
   - `local-capability-registry.mjs`: dynamic capability discovery, OS compatibility checks, permissions, JSON-Schema validation, health & metrics, and generic Appium capability registration (`local.automation.*`).
   - `local-workflow-runtime.mjs`: durable local workflow storage, versioning, `workflow_invoke` / `sub_workflow` nesting, transitive cycle rejection, `syncGlobalWorkflow` provenance, timeout/cancellation, and secret redaction.
   - `local-vault.mjs`: AES-256-GCM encrypted remote-local Vault for machine-local app sessions only; strictly enforces `atax-vault-sole-provider-v1` by rejecting central cloud-provider secrets.
   - `local-runtime-bootstrap.mjs`: wires the local runtime into `atax-local-worker.mjs`, publishing normalized `metadata.localRuntime` in heartbeats and handling `remote.*` / `local.*` dispatches with coordinator-driven heartbeat cancellation.

3. **Techne First-Class Remote Nodes (`shared/remote-workflow-protocol.mjs`, `tools/atax-mcp/remote-workflow-adapter.mjs`, `src/utils/workflowModuleCatalog.ts`, `src/components/WorkflowNodes.tsx`, `src/components/WorkflowsView.tsx`)**
   - `remote_workflow` is registered in `WORKFLOW_NODE_KINDS` and `BUILT_IN_NODE_KIND_TO_CATEGORY` (`techne`).
   - `atax_workflow(operation="discover")` and `GET /api/remote` expose normalized `remoteWorkers` (`workerId`, `os`, `availability`, `automationDriver`, `capabilities`, `localWorkflows`, `inputSchema`, `outputSchema`).
   - Techne editor (`WorkflowsView`) dynamically discovers `/api/remote` workers, renders `RemoteWorkflowNode`, and executes remote workflows via `/api/mcp` without hardcoding machines or app workflows.

4. **Persistent Reusable & Composable Workflows (`shared/capability-workflow-contract.mjs`, `tools/atax-mcp/capability-workflow-service.mjs`, `tools/atax-mcp/workflow-entrypoint.mjs`)**
   - Reuse-first `discover`, `search`, `compose` (`prevent_duplicate` / `reuse_existing`), `deprecate`, dependency extraction (including `workflow_invoke`, `sub_workflow`, and `remote_workflow`), `graphSignature`, typed I/O mapping, transitive cycle prevention, un-truncated nested outputs, and full caller/callee provenance.
