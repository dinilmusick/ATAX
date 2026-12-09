# Cloudflare Workers Runtime Constraints — Mandatory Engineering Rules

> **This document is a hand-off prompt.** Give it verbatim to any agent (human or AI) that writes,
> reviews, or deploys code for any Cloudflare Workers application in this ecosystem. The agent must
> treat the rules in Section 3 as hard requirements, not suggestions, and must verify them before
> declaring any task complete.

---

## 1. Why this exists (evidence-backed incident, ATAX `/mcp` outage)

On 2026-12-09 the ATAX MCP Worker (`atax.dextro1n1laevo.workers.dev`) began intermittently returning
`503 Service Unavailable` (`CONNECTION_CLOSED`) on authenticated MCP calls while:

- `GET /` stayed `200 OK` (edge-cached static assets),
- `GET /api/settings/status` stayed `200 OK`,
- unauthenticated `/mcp` still returned a clean `401`.

**Root cause:** read operations fanned out to every connected provider account inside a single
Worker invocation. Three code paths did this independently:

1. `atax_accounts_list` live-probed all ~28 configured provider accounts whenever cached usage
   snapshots were missing — each account cost one upstream probe fetch **plus** one Supabase
   persist RPC.
2. `getCapabilityOverview` (settings snapshot) ran the identical unbounded
   `Promise.allSettled(accounts.map(...))` fanout.
3. `atax_capacity_usage` refreshed every target account with an unbounded `Promise.all`.

With 28 accounts, one request issued 28+ upstream fetches and 28+ RPC writes on top of auth, config,
and storage reads — far past the **50 subrequests per invocation** limit. The runtime killed the
Worker mid-request; the client saw the connection die as `503 CONNECTION_CLOSED`. Sibling reads in
the same invocation were starved too: the Supabase Storage read for theme packs failed with
`"Canonical storage network transport error"` because its `fetch` threw once the subrequest budget
was exhausted.

**Key lesson:** the failure was not an outage of any upstream provider, and not authentication. It
was a design that ignored the platform's per-invocation budgets. Nothing in local development,
typecheck, or ordinary tests catches it, because the limit only exists inside the deployed runtime.

---

## 2. The hard platform limits you must design around

Cloudflare Workers enforce per-invocation resource budgets. Exceeding any of them kills the
isolate mid-request; the client sees `503`, `1102`, `1101`, or a dropped connection — never a
graceful error from your own code.

| Budget | Free plan | Paid plan (defaults) | Notes |
| --- | --- | --- | --- |
| Subrequests per invocation (fetch/RPC/service bindings) | **50** | 1000 | Each `fetch()`, KV op, R2 op, RPC call, queue send counts. A retried failed fetch counts again. |
| CPU time per invocation | **10 ms** | 30 s (configurable up to 5 min) | JS execution only, excludes awaiting network, includes JSON parse/serialize of large payloads. |
| Memory | 128 MB | 128 MB | Large in-memory aggregation, big `JSON.stringify`, or unbounded arrays will exceed this. |
| Response/stream size | — | — | Streaming is fine; buffering huge payloads is not. |
| Simultaneous open connections | 6 | 6 | Unbounded parallel fetches queue and stall. |

Treat these as **budgets to spend**, not limits to discover. Every endpoint gets an explicit
subrequest budget written next to it, enforced by tests.

### Client-side symptom mapping

- `503` with `CONNECTION_CLOSED` / connection reset on an authenticated endpoint, while lightweight
  endpoints stay healthy → almost always the Worker was killed: subrequest limit, CPU limit, memory,
  or an unhandled exception after partial work. Check those four before blaming upstream providers.
- Intermittency that correlates with payload breadth (more accounts, more items, bigger snapshots)
  → budget exhaustion, not flaky infrastructure.

---

## 3. Mandatory engineering rules (enforce in every Workers codebase)

### R1 — Reads never fan out to all accounts/items
A read/list endpoint must serve cached or persisted state. Live upstream probing on a read path is
capped per invocation (ATAX reference constant: `MAX_LIVE_REFRESHES_PER_CALL = 3`). Freshness is
reached by repeated cheap bounded calls or by async/scheduled refresh, never by probing everything
synchronously.

### R2 — Every fanout has an explicit, tested budget
Before writing any `array.map(async ...)` / `Promise.all` / `Promise.allSettled` over a
data-dependent collection (accounts, repos, workers, tenants), you must:
1. State the worst-case subrequest count of the loop (per-item fetches + per-item writes + fixed
   overhead), and
2. Cap the collection size per invocation, and
3. Pin the cap in a regression test that fails if the budget grows.

If the worst case exceeds ~20 subrequests on the Free plan, the design is wrong — paginate, batch
upstream APIs, or move the fanout to a queue/cron/Durable Object.

### R3 — Bounded concurrency, always
Never launch an unbounded number of parallel fetches. Use a bounded runner (concurrency 2–4) or
sequential chunks. `Promise.all(hugeArray.map(fetch))` is banned for data-dependent arrays. Each
item gets its own `try/catch` — one account's failure must degrade that item only, never the
request (`Promise.allSettled` alone is not enough; it must also be bounded and capped).

### R4 — Count retries against the budget
A retry is a subrequest. Retries on transient transport errors are allowed only: once, with short
backoff, and only when the path's total budget stays well under the limit. Never retry in a loop.
Never retry when the failure may itself be budget exhaustion ("Too many subrequests" surfaces as a
generic fetch `TypeError`, indistinguishable from a network error — treat mass simultaneous fetch
failures as a signal to back off entirely, not to retry harder).

### R5 — Timeout every upstream call
Every `fetch` gets a deadline (`AbortSignal.timeout(...)` or an `AbortController` + timer). No
deadline, no deploy. Distinguish timeouts from network errors in the error taxonomy so callers get
honest statuses (ATAX reference: `TIMEOUT`/504 vs `NETWORK_ERROR`/503).

### R6 — Reads serve cache; refresh is explicit and per-account
Persist provider/account usage snapshots (with `observed_at` timestamps and a confidence field) and
surface that freshness to users. Provide a per-account, single-target refresh action for stale data
(one account per invocation ≈ 1–3 subrequests) instead of a "refresh all" that probes everything.

### R7 — Budget accounting includes the hidden calls
Auth (JWKS fetch), runtime config loads, per-call state hydration, telemetry RPCs, and persist
writes all count. When you add any new call to a request path, update that path's subrequest budget
and its test.

### R8 — CPU and memory discipline
- Do not parse/serialize unbounded payloads: cap list sizes, truncate log/payload strings, cap
  response JSON (ATAX caps tool results and redacts secrets before serialization).
- `structuredClone`/`JSON.stringify` of large objects on the Free plan's 10 ms CPU budget is a real
  failure mode; keep hot-path objects small or stream.
- Batch endpoints enforce `maxItems` on every array argument and reject oversized bodies early.

### R9 — Fail honestly, degrade per-section
When a subsystem cannot be reached, return a structured degraded result (status + reason + last
known good data) rather than crashing the whole response. One failed source must not blank an
entire dashboard snapshot.

### R10 — Verify like the runtime, not like your laptop
Before declaring any Worker change done:
1. `tsc --noEmit` and the full test suite pass.
2. `npx wrangler deploy --dry-run --config <wrangler.toml>` bundles cleanly.
3. New fanout paths have a budget regression test (see R2).
4. The deployed endpoint is smoke-tested live (unauthenticated probe at minimum; authenticated
   probe of the heaviest read path if credentials are available), watching for `503/CONNECTION_CLOSED`
   under realistic data volume (not an empty test dataset — budgets only break with real fanout size).

---

## 4. Reference implementation (ATAX, post-fix)

These are the concrete patterns that resolved the incident; port them to other apps:

- `tools/atax-mcp/unified-tools.mjs` — `MAX_LIVE_REFRESHES_PER_CALL`, `LIVE_REFRESH_CONCURRENCY`,
  `pickAccountsForLiveRefresh()` (priority: missing snapshot → stale → none), `runBounded()`
  (bounded-concurrency runner preserving result order and per-item isolation).
- `server/supabaseVault.ts` — `getCapabilityOverview` bounded refresh: sort candidates
  (missing before stale), `slice(0, MAX_OVERVIEW_LIVE_REFRESHES)`, worker-pool with per-account
  `try/catch`, cached snapshot served for everything else.
- `tools/atax-mcp/data-api-ledger.mjs` — `storage()`: single retry on transient network error,
  distinct `TIMEOUT` vs `NETWORK_ERROR` ledger errors.
- `tools/atax-mcp/unified-platform.test.mjs` — regression tests that count fetcher invocations and
  assert `<= budget` for both `atax_accounts_list` (≤3 probes) and `atax_capacity_usage` (≤6 refreshes)
  with 8 configured accounts.
- `src/components/ComputeEnvironmentsPanel.tsx` — UI serves cached quotas with last-observed
  timestamps and a per-account refresh button (one account per click), never a refresh-all fanout.

Fix PR for the incident: dinilmusick/ATAX#1928 (merged 2026-12-09).

---

## 5. Copy-paste agent prompt (short form)

When handing this to an agent that will modify a Cloudflare Workers app, prepend this compact form:

```text
You are working on a Cloudflare Workers application. Hard runtime budgets apply per invocation:
50 subrequests and 10ms CPU on the Free plan (1000 subrequests / 30s CPU on paid). Exceeding them
kills the Worker mid-request and clients see 503 CONNECTION_CLOSED. This already caused a production
outage (ATAX /mcp, 2026-12-09): read endpoints fanned out to all ~28 provider accounts in one
invocation (28 probe fetches + 28 persist RPCs + auth/config/storage reads >> 50 subrequests).

Non-negotiable rules for your change:
1. Read/list endpoints serve cached/persisted state. Live upstream probes on reads: max 3 per
   invocation, oldest-stale first, per-item error isolation.
2. Any loop of data-dependent fetches/RPCs must have a stated, tested worst-case subrequest budget;
   cap the collection per invocation; use bounded concurrency (2-4). Promise.all over unbounded
   arrays is banned. Worst case > ~20 subrequests = redesign (paginate/batch/queue/cron).
3. Retries count against the budget: at most one, only on transient errors, only if the path stays
   under budget. Mass simultaneous fetch failures = back off, do not retry harder.
4. Every upstream fetch has a timeout (AbortSignal.timeout). Distinguish TIMEOUT from NETWORK_ERROR.
5. Persist per-account usage snapshots with observed_at + confidence; expose a per-account refresh
   (1-3 subrequests), never refresh-all-on-read.
6. Count hidden subrequests (auth/JWKS, config loads, telemetry, persist writes) in every budget.
7. Cap list sizes, array maxItems, and response serialization; never buffer unbounded payloads.
8. Degrade per-item/per-section: one failed source returns a structured unavailable status, never
   crashes the whole response.
9. Before done: typecheck, full tests, `wrangler deploy --dry-run`, a regression test pinning any
   new budget, and a live smoke test of the heaviest read path watching for 503/CONNECTION_CLOSED.
If your change adds a fanout you cannot budget, stop and report the blocker instead of deploying it.
```
