# ATAX Worker Registry + Work Triggers

This document defines the completed backend-driven Work Trigger and AI inference trickling fleet across multiple Cloudflare deployments.

## Canonical separation
- **Worker Registry** (`atax_workers`) answers which deployments are alive and how utilized they are, keyed by canonicalized HTTPS `APP_URL` (`atax_canonicalize_app_url_v1`).
- **ATAX Work Trigger** (`atax_work_triggers`) is a durable backend event representing one unit of work opportunity (`queued -> claimed -> running -> completed/failed/expired`).
- **Dispatcher** (`atax_work_trigger_dispatch_one_v1`) selects **exactly one** eligible active worker via `FOR UPDATE SKIP LOCKED`, assigns a time-bounded `dispatch_token`, and delivers `POST <APP_URL>/internal/atax/work-trigger`.
- **WorkSocket** (`atax_work_sockets`) remains the canonical work/intelligence contract.
- **Inference capacity ledger** (`atax_inference_capacity`) tracks per-`(provider_id, account_alias, model_id)` quota, reservations, safety margin (`safety_fraction`, default `0.70`), and runtime rate-limit/token observations (`atax_inference_capacity_observe_v1`).
- **Transient Agent** (`atax_agent_instances`) is hydrated for bounded execution and attached to the exact WorkSocket (`atax_agent_attach_socket_v1`); ATAX never becomes a resident agent scheduler.

## Worker identity & liveness
Every deployment supplies `APP_URL`. `atax_canonicalize_app_url_v1` normalizes scheme/host to lowercase, strips trailing slashes, and rejects non-HTTPS, query/fragment, credentialed, or private/loopback URLs.

Lifecycle:
`APP_URL -> register (idempotent) -> heartbeat (*/2 * * * *) -> eligible -> dispatch -> claim -> start (running) -> finish -> reconcile`

Workers exceeding the 90-second heartbeat window transition to `stale` and are excluded from dispatch until a subsequent heartbeat or registration reactivates them (`disabled` and `draining` workers remain excluded).

## Dynamic multi-account trickle & reconciliation
- `atax_work_trigger_trickle_v1` dynamically scales its batch limit with active `(provider_id, account_alias)` capacity rows and active workers, enforces `safety_fraction` (~0.70) and `observed_remaining_calls`, matches `model_score >= minimum` within `tolerance`, and atomically reserves capacity (`capacity_reserved = true`) before creating a trigger.
- `atax_work_trigger_reconcile_v1` marks stale workers, clears expired dispatch tokens (>60s), expires past-deadline queued triggers, fails timed-out `claimed`/`running` triggers (>15m), decrements `active_invocations`, and idempotently releases orphaned capacity reservations (`capacity_released = true`).
- `atax_work_trigger_schedule_maintenance_v1` schedules periodic `inference.catalog_refresh` checks using free-tier capacity.
