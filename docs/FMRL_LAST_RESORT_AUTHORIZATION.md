# FMRL Last-Resort Authorization Contract

Status: implementation foundation / handoff specification  
Target: `dinilmusick/ATAX`  
Branch: `feat/fmrl-last-resort-authorization`

## Decision

FMRL remains supported. It is not a general-purpose compute tier and must never be selected automatically. It is the final, explicitly user-authorized emergency route after Gravity has evaluated every eligible non-FMRL route for the requested workload.

The existing disposable FMRL bridge lifecycle remains in place: exact private-source revision, isolated execution, unconditional cleanup, and independent cleanup verification. This change hardens the authorization boundary; it does not retire FMRL or weaken its cleanup guarantees.

## Required user experience

1. The MCP client asks Gravity to evaluate the workload using the normal provider order.
2. If a suitable non-FMRL route is available, use it. Do not mention or offer FMRL merely because it exists.
3. If no eligible non-FMRL route remains, return a structured `requires_user_decision` result. Do not dispatch, provision a bridge, create a public repository, or select an account.
4. The MCP client presents a clear prompt, for example:

   > No eligible execution provider is currently available for this workload. FMRL is the final disposable fallback and may create a temporary public bridge repository. Do you want to use FMRL?

5. If the user declines, cancels, or does not answer, stop safely. Report that execution did not start.
6. Only after approval, retrieve the eligible FMRL host-account aliases and ask the user to select one. Do not silently choose the default account, rotate accounts, or reuse a previous selection.
7. Show the selected account, source repository/ref, host/source account distinction, runner, and relevant public-bridge exposure before dispatch. Obtain any additional confirmation required by the existing FMRL contract.
8. Dispatch only with a workload-bound approval and the explicitly selected account. Record the decision and account in the execution audit.
9. Poll to terminal state and independently verify cleanup. A successful dispatch response is not proof that CI succeeded or cleanup completed.

## Non-negotiable invariants

- FMRL is strictly last resort. All eligible non-FMRL providers must be evaluated first for the exact workload requirements.
- No automatic FMRL activation, including on timeout, provider error, quota exhaustion, or generic catch/fallback paths.
- Every FMRL dispatch requires explicit, fresh user approval for that specific workload. Approval is not reusable across workloads, repositories, refs, or runs.
- Account selection is a separate mandatory user decision made after FMRL approval and before provisioning.
- No implicit account default, account rotation, or automatic host-account substitution for FMRL.
- `force_fmrl` is not an authorization bypass. It may request consideration of FMRL, but it cannot skip provider evaluation, user approval, or account selection.
- A client that cannot obtain interactive user approval must fail closed and return a structured pending/blocked result; it must not dispatch.
- Keep FMRL host-account and private-source-account identities distinct. If the selected host account cannot read the private source, the client must separately ask the user to choose/authorize a source account. Never infer consent to expose source credentials from host-account selection.
- Display that a disposable public `FMRL-*` bridge may be created, and explain what source information is copied into the isolated runner. Do not expose secrets in the bridge.
- Approval binds to a canonical workload fingerprint including repository, exact commit SHA, operation/command, runner requirements, and relevant workflow configuration. Any material change invalidates approval.
- Cancellation or denial must be side-effect-free: no bridge creation, dispatch, or account mutation.
- Preserve unconditional cleanup on success, failure, timeout, and cancellation; independently verify the bridge is absent before reporting cleanup success.
- Never report success based solely on controller dispatch acceptance.
- Emit structured, redacted audit evidence: route evaluation, rejected/unavailable alternatives, approval state and timestamp, selected aliases, workload fingerprint, dispatch correlation ID, terminal result, and cleanup verification. Never persist raw credentials or secret values.

## Suggested state machine

```text
evaluating
  -> non_fmrl_ready -> executing_non_fmrl
  -> no_non_fmrl_route -> awaiting_fmrl_approval
       -> declined | cancelled | expired -> stopped
       -> approved -> awaiting_fmrl_account
            -> account_cancelled -> stopped
            -> account_selected -> final_preflight
                 -> preflight_failed -> stopped
                 -> approved_and_valid -> dispatching_fmrl
                      -> running -> verifying_cleanup
                      -> terminal -> completed | failed
```

No transition may enter `dispatching_fmrl` without both a valid workload-bound approval and an explicit account selection.

## Implementation areas to inspect

The completing agent must inspect the current main/branch source before editing and trace every FMRL entry point, not assume these paths are exhaustive:

- `tools/atax-mcp/gravity-router.mjs` and its declarations/tests: provider eligibility and final-route decision.
- `tools/atax-mcp/fmrl-orchestrator.mjs`: orchestration and any direct/forced dispatch path.
- `tools/atax-mcp/ci-allocator.mjs`: account selection and CI fallback paths.
- `tools/atax-mcp/unified-tools.mjs`: capability registration, schemas, confirmation metadata, and routing adapters.
- `tools/atax-mcp/gravity-resource-sources.mjs` and related runtime modules: shared Gravity dispatch boundary.
- MCP client system instructions / interaction contract: presenting the approval prompt, then the account picker, and returning the user's explicit decision.
- All tests, workflow definitions, docs, and any alternate FMRL dispatch call sites.

Do not create a parallel routing architecture. Reuse the canonical Gravity/Techne Workflow path and existing FMRL disposable-run lifecycle.

## Required implementation and verification

1. Trace all call paths and document the actual route ordering and every FMRL dispatch site.
2. Introduce a typed, workload-bound approval decision and an explicit account-selection result at the canonical dispatch boundary. Reject missing, stale, mismatched, or replayed decisions.
3. Ensure the MCP client contract performs two distinct interactions: approval first, account selection second. If the MCP transport cannot safely represent the interaction, return a structured decision-required response and wait for the client rather than guessing.
4. Remove automatic dispatch from all fallback/error/timeout/rotation paths. Ensure no code path can invoke the FMRL endpoint directly around the gate.
5. Update capability metadata and endpoint contracts so FMRL is marked as requiring confirmation. Remove misleading defaults that could select a host account silently.
6. Preserve independent source-account authorization where private repository access is needed.
7. Add unit, integration, and regression tests covering:
   - each non-FMRL route wins when eligible;
   - FMRL is offered only when all eligible non-FMRL routes are unavailable or insufficient;
   - no prompt/no approval means no FMRL side effect;
   - decline/cancel/expiry means no FMRL side effect;
   - approval without account selection means no FMRL side effect;
   - selected account is the only host account used;
   - private-source account is independently authorized when distinct;
   - `force_fmrl`, retries, timeouts, provider errors, and account rotation cannot bypass the gate;
   - approval cannot be replayed for a different workload/ref;
   - cleanup is attempted and independently verified on all terminal paths.
8. Run relevant tests, type checks, lint, and a full FMRL call-site audit. Report exact commands and results. Do not claim live provider execution unless actually performed.

## Acceptance criteria

- A non-FMRL provider is always selected whenever it is eligible for the requested workload.
- If no non-FMRL provider is eligible, the client receives a decision-required response and FMRL has not yet been invoked.
- User denial, cancellation, timeout, or lack of an interactive client causes zero FMRL provisioning/dispatch side effects.
- User approval alone is insufficient: a specific host account must also be selected.
- The exact selected account and workload-bound approval reach the canonical FMRL dispatch boundary and are verified there.
- No alternate code path bypasses the authorization boundary.
- FMRL cleanup and independent absence verification remain mandatory.
- Tests prove these properties, and the PR documents any remaining limitations.

## Scope boundaries

- Keep FMRL and its disposable bridge mechanism.
- Do not make FMRL a default provider or automatic fallback.
- Do not delete FMRL modules, accounts, workflows, or credentials as part of this change.
- Do not broaden the work into general CI-provider refactoring except where necessary to close a proven FMRL bypass.
- Do not merge this PR. The repository owner will coordinate and merge it together with other parallel work.
