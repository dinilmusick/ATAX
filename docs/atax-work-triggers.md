# ATAX Worker Registry + Work Triggers

This document defines the groundwork for backend-driven work distribution across multiple Cloudflare deployments.

## Canonical separation
- **Worker Registry** answers which deployments are alive and how utilized they are.
- **ATAX Work Trigger** is a durable backend event representing one unit of work opportunity.
- **Dispatcher** selects exactly one eligible worker for a trigger.
- **WorkSocket** remains the canonical work/intelligence contract.
- **Inference capacity** selects provider account/model capacity after dispatch.
- **Transient Agent** is instantiated for bounded execution; ATAX does not become a resident agent scheduler.

## Worker identity
Every deployment supplies `APP_URL`. Registration is idempotent by `app_url`.

Lifecycle:
`APP_URL -> register -> heartbeat -> eligible -> dispatch -> utilization update -> heartbeat`

Liveness is based on `last_heartbeat_at`; utilization is represented separately by `active_invocations`, `invocation_count`, and `last_used_at`.

## Work Trigger invariant
**One queued trigger must be claimed by at most one worker.**

The database claim RPC is the concurrency boundary. A dispatcher must never broadcast a trigger to every deployment.

## Required completion work
1. Wire `APP_URL` registration into the Cloudflare Worker lifecycle.
2. Add the continuous/scheduled heartbeat mechanism appropriate to the deployment runtime.
3. Add stale-worker reconciliation and draining/disable semantics.
4. Implement durable dispatcher selection and atomic trigger delivery/retry.
5. Add worker utilization accounting around real invocation start/finish.
6. Add trigger event delivery/polling so workers receive only triggers assigned to them.
7. Bridge a claimed trigger to its WorkSocket.
8. Add provider-account quota/capacity ledger with per-account remaining capacity and reset windows.
9. Implement tolerance-based intelligence matching: `abs(model_score - socket_score) <= tolerance`, plus capability, deadline, availability, and cost constraints.
10. Convert capacity opportunities into transient-agent hydration and WorkSocket attachment.
11. Record execution/evidence and feed observed model/worker performance back into routing calibration.
12. Add integration tests for concurrent workers, duplicate delivery prevention, stale workers, retries, quota exhaustion, and intelligence tolerance.

## Existing assets to reuse
- `atax_work_sockets`
- `atax_intelligence_models`
- `atax_agent_instances`
- `atax_agent_daily_quota`
- `atax_agent_hydrate_v1`
- `atax_agent_attach_best_v1`
- `atax_agent_quota_tick_v1`
- `atax_inference_execute`
- existing provider account aliases, weighted account rotation and failover
- existing worker suitability scoring

The completing implementation must reconcile these existing mechanisms rather than create parallel registries.

## Explicit non-goals of this groundwork
This PR does not implement a resident scheduler, worker gossip, broadcast dispatch, provider quota scraping, or the complete inference trickle loop.