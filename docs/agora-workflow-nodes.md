# Agora — Messaging and Collaboration Workflow Node Category (ATAX 3.0)

## Overview

Agora exposes ATAX's real messaging and collaboration capabilities as a typed, composable Techne Workflow node category (`kind: "agora_message"`, `category: "agora"`).

Every Agora operation maps 1:1 to an existing, verified repository implementation — **zero messaging logic is duplicated**:

1. **Gmail** (`tools/atax-mcp/gmail-tools.mjs`) — 10 operations routed through `resolveUnifiedCredential(ctx.env, principal, 'gmail', account)` with owner-scoped unified provider accounts.
2. **ATAX Remote Messaging & Group Chat** (`tools/atax-mcp/local-worker-tools.mjs`, `tools/atax-mcp/remote-control-store.mjs`, `tools/atax-mcp/remote-messaging-llm.mjs`) — 9 operations with `assertMutationAuthorized`, channel/group/worker routing, 30-day rolling retention, polls, questionnaires, and scoped mentions.
3. **Scoped Mention Authorization** (`shared/mention-authorization-contract.mjs`) — preserves the invariant that mentioning `@agent`, `@Atax`, Brain, Vision, Goal, Storage Volume, or Workflow identifies the resource and never grants ambient permissions or exposes credentials.

## Supported Operations (19 Real Operations)

### Gmail Channel (`channel: "gmail"`)

| Agora Operation | Underlying Tool | Side Effect | Scope | Confirmation Policy | Idempotency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `gmail_profile_get` | `atax_gmail_profile_get` | `read` | `atax:read` | None | No |
| `gmail_labels_list` | `atax_gmail_labels_list` | `read` | `atax:read` | None | No |
| `gmail_messages_list` | `atax_gmail_messages_list` | `read` | `atax:read` | None | No |
| `gmail_message_get` | `atax_gmail_message_get` | `read` | `atax:read` | None | No |
| `gmail_thread_get` | `atax_gmail_thread_get` | `read` | `atax:read` | None | No |
| `gmail_drafts_list` | `atax_gmail_drafts_list` | `read` | `atax:read` | None | No |
| `gmail_draft_create` | `atax_gmail_draft_create` | `write` | `atax:write` | None (unsent draft) | Yes |
| `gmail_message_send` | `atax_gmail_message_send` | `external_send` | `atax:write` | **Required** | Yes |
| `gmail_message_modify` | `atax_gmail_message_modify` | `write` | `atax:write` | None (reversible) | Yes |
| `gmail_message_delete` | `atax_gmail_message_delete` | `destructive` | `atax:write` | **Required when `action: "delete"`** (+ `confirm_permanent_delete: true`) | Yes |

### ATAX Remote Messaging & Group Chat Channel (`channel: "atax_remote"`)

| Agora Operation | Underlying Tool | Side Effect | Scope | Confirmation Policy | Idempotency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `remote_messages_list` | `atax_compute_remote_messages_list` | `read` | `atax:read` | None | No |
| `remote_message_send` | `atax_compute_remote_message_send` | `external_send` | `atax:write` | **Required** | Yes |
| `remote_chat_groups_list` | `atax_compute_remote_chat_groups_list` | `read` | `atax:read` | None | No |
| `remote_chat_group_create` | `atax_compute_remote_chat_group_create` | `write` | `atax:write` | None | Yes |
| `remote_chat_group_update` | `atax_compute_remote_chat_group_update` | `write` | `atax:write` | None | Yes |
| `remote_chat_group_delete` | `atax_compute_remote_chat_group_delete` | `destructive` | `atax:write` | **Required** | Yes |
| `remote_chat_mentions_list` | `atax_compute_remote_chat_mentions_list` | `read` | `atax:read` | None | No |
| `remote_message_poll_vote` | `atax_compute_remote_message_poll_vote` | `write` | `atax:write` | None | Yes |
| `remote_message_questionnaire_submit` | `atax_compute_remote_message_questionnaire_submit` | `write` | `atax:write` | None | Yes |

## Safety, Routing, and Governance Policies

- **No silent sends on compose/validate**: `validateAgoraNode()` is pure and never invokes tools. `evaluateAgoraSideEffectPolicy()` blocks `gmail_message_send`, `remote_message_send`, `remote_chat_group_delete`, and permanent `gmail_message_delete` (`action: "delete"`) with `status: "blocked"` and `code: "CONFIRMATION_REQUIRED"` unless explicit confirmation (`confirmed: true`) is present.
- **No policy bypass**: Setting `allowUnconfirmedExternalSend: true` or `confirmationRequired: false` on a confirmation-required operation fails validation.
- **Secret hygiene**: Raw tokens, OAuth refresh tokens, private keys, or secret-named fields inside node definitions fail validation (`detectEmbeddedSecrets`) and are redacted from outputs (`boundAgoraOutput`).
- **Account & channel routing**: Gmail nodes forward `account` to `resolveUnifiedCredential` without guessing when multiple accounts exist. ATAX Remote nodes preserve `workerId`, `groupId`, and `channelId` validation.
- **Idempotency**: Supplying `idempotencyKey` on write/send operations deduplicates retries per `(principalId, operation, idempotencyKey)` and returns `idempotentReplay: true` without re-transmitting messages.
- **Neura & cross-module compatibility**: `normalizeAgoraFromNeuraInput()` maps Neura/LLM/Brain/Hydra/Ferna/Terra outputs (`summary`, `answer`, `subject`, `body_text`, `body_html`, `body`, `to`, `groupId`, `workerId`, `mentionedEntities`) into Agora node parameters while preserving explicit node overrides.

## Techne Core / Final Reconciler Integration Request

Per ATAX 3.0 agent ownership boundaries, this PR strictly owns Agora module files (`shared/elements/agora/*`, `tools/atax-mcp/elements/agora-workflow-adapter.mjs`, `tools/atax-mcp/elements/agora-workflow.test.mjs`, `docs/agora-workflow-nodes.md`) and does **not** edit Techne core runtime files.

To wire Agora into Techne's core workflow engine during final reconciliation, apply these 4 minimal hookups:

1. **`shared/elements/index.mjs`** (and `.d.mts`/`.d.ts`):
   - Re-export `shared/elements/agora/contract.mjs`.
2. **`shared/capability-workflow-contract.mjs`**:
   - Import `AGORA_NODE_KIND`, `AGORA_PORT_COMPATIBILITY`, `validateAgoraNode` from `./elements/agora/contract.mjs`.
   - Add `AGORA_NODE_KIND` (`'agora_message'`) to `WORKFLOW_NODE_KINDS`.
   - Add `[AGORA_NODE_KIND]: AGORA_PORT_COMPATIBILITY` to `WORKFLOW_MODULE_PORT_COMPATIBILITY`.
   - Add `else if (kind === AGORA_NODE_KIND)` branch in `validateWorkflowDefinition()` delegating to `validateAgoraNode(node)`.
3. **`tools/atax-mcp/capability-workflow-service.mjs`**:
   - Accept optional `agoraExecutor` in service options (defaulting to `createAgoraExecutor()`).
   - Add `else if (kind === AGORA_NODE_KIND)` dispatch branch passing `{ node, upstreamInput: nodeInput, confirmed, principal, db, context, workflowId, runId }` to `agoraExecutor`, surfacing `status: 'blocked'` receipts directly when `CONFIRMATION_REQUIRED` is returned.
4. **Module Discovery / UI Palette** (when frontend reconciles):
   - Surface `listAgoraNodeDescriptors()` under the `agora` category in the Techne workflow composer.
