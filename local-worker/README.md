# ATAX Remote — Machine Runtime

Run your own **macOS** (including **2014 Intel i5 running macOS Monterey 12.7.6**) and **Ubuntu** machines as ATAX Remote machines for persistent compute and future hosted application runtimes—no port forwarding, no public SSH exposure, and no third-party cloud credentials required.

This plugs into ATAX's existing provider/environment architecture as the canonical ATAX Remote machine provider (legacy provider ID: **`local_daemon`**) (`local_daemon:local_macos_intel` and `local_daemon:local_ubuntu_linux`) alongside Google Cloud Shell and GitHub CI, and exposes its operations automatically inside **`atax_module_workers`**.

## Requirements

- **Zero npm dependencies** (pure Node.js ESM using built-in `fetch`).
- **Node.js 18 or 20 LTS** (recommended for macOS Monterey 12.7.6 Intel x64; Node 18+ works on Ubuntu).
- **`git`** installed in `PATH` (plus `pnpm`, `npm`, or `bun` as needed by your projects).

## 0. One-Command Cross-Machine Setup (`setup.sh`)

Use [`setup.sh`](setup.sh) on any **macOS** (Intel or Apple Silicon) or **Ubuntu / Linux** machine to automatically detect the OS/architecture, locate Node.js `>= 18`, clone/update `ATAX` if needed, automatically fetch a scoped per-device token (via one-click Google Sign-In or an ATAX MCP agent — zero manual tokens required!), install and start the OS background daemon (`launchd` on macOS, `systemd` on Linux), and verify live registration:

```bash
# From an existing ATAX checkout (no manual token needed!):
./local-worker/setup.sh

# Or on a brand-new machine (clones ~/ATAX, pairs automatically via browser/MCP, and starts):
curl -fsSL https://raw.githubusercontent.com/dinilmusick/ATAX/main/local-worker/setup.sh | bash

# Optional: pass a pre-shared token directly if automation cannot open a browser:
./local-worker/setup.sh --token "<your-atax-worker-token>"
```

Useful options:
- `--token <token>` — Optional explicit token (skips browser/MCP pairing if provided)
- `--re-enroll` — Force fresh device pairing even if `~/.atax-worker-token` exists
- `--no-browser` — Do not auto-open browser during pairing (prints pairing code/URL instead)
- `--server-urls <u1,u2,...>` — Comma-separated ATAX Remote URLs (or repeat `--server-url`). Defaults to the known Workers (`https://atax.dextro1n1laevo.workers.dev,https://atax.todadjp.workers.dev`); once connected to any healthy Worker, the daemon subscribes to Supabase Realtime push events (`GET /api/local-workers/events`, zero polling), auto-discovers all active Workers registered in Supabase (`public.atax_workers` via `GET /api/local-workers/fleet` + Realtime events), and fails over automatically on disconnects or errors.
- `--id <worker-id>` — Custom worker ID (defaults to `<hostname>-<os>-<arch>`)
- `--dir <path>` — Custom ATAX repo path (defaults to current checkout or `~/ATAX`)
- `--system` — (Linux) Install system-wide `/etc/systemd/system/atax-local-worker.service`
- `--status` — Check service status and live registration on the ATAX server
- `--uninstall` — Stop and remove the daemon

### Easy Start, Graceful Stop & Status Controls

Use the control scripts in `local-worker/` at any time:

```bash
./local-worker/start-worker.sh          # Start the background worker daemon
./local-worker/stop-worker.sh           # Gracefully finish active tasks, mark offline, then stop
./local-worker/stop-worker.sh --force   # Force immediate stop (aborts active task)
./local-worker/worker-ctl.sh restart    # Drain active tasks, then restart
./local-worker/worker-ctl.sh status     # Service state, active job state, and live server list
./local-worker/worker-ctl.sh logs -f    # Follow live daemon logs
```

When stopping without `--force`, the daemon enters drain mode: it stops claiming new queued jobs, **waits for any currently running task and all its steps to finish**, marks itself `offline` on the ATAX server, and only then unloads the service. Single `SIGINT`/`SIGTERM` signals also drain cleanly before exiting.

### macOS Menu Bar & One-Click Toolbar Toggle

On macOS (`setup.sh` installs this automatically unless `--no-menubar` is passed, or run `./local-worker/macos/install-macos-menubar.sh`):

- **`/Applications/ATAX Remote.app`** (auto-started in the top-right **Menu Bar**):
  - **Left-Click** toggles the worker immediately (`Start` ↔ `Graceful Stop`, finishing any active task before going offline).
  - **Right-Click** (or `Control`/`Option`-click) opens the dropdown menu with live status, active job/step, `Force Stop`, `Restart`, `Open Live Logs in Terminal`, `Re-pair Device`, and a toggle for left-click behavior.
- **`/Applications/Toggle ATAX Remote.app`**: standalone one-click toggle launcher you can drag into your **Dock** or **Finder Toolbar** (`⌘ + Drag`) or trigger via **Spotlight**.

The token is saved with `0600` permissions in `~/.atax-worker-token` so subsequent runs do not require re-entering it. On the server side, `/api/remote/*` (legacy `/api/local-workers/*` remains supported) accepts per-device scoped tokens stored hashed in `public.atax_local_worker_tokens` as well as `ATAX_LOCAL_WORKER_TOKEN_SHA256` / `MCP_SHARED_TOKEN_SHA256` in `atax_private.mcp_server_settings` (Supabase URL/key stay strictly server-side on the Cloudflare Worker).

## 1. Manual Install on macOS Monterey 12.7.6 (Intel Mac)

```bash
cd local-worker
chmod +x install-daemon.sh uninstall-daemon.sh

ATAX_SERVER_URL="https://atax.<your-subdomain>.workers.dev" \
ATAX_WORKER_TOKEN="<your-atax-mcp-or-worker-token>" \
ATAX_WORKER_ID="intel-mac-monterey" \
./install-daemon.sh
```

This creates and loads `~/Library/LaunchAgents/com.atax.local-worker.plist` with `RunAtLoad` and `KeepAlive`, so the daemon starts automatically on login and restarts if it ever exits.

Check logs:
```bash
tail -f ~/Library/Logs/atax-local-worker.log
```

## 2. Install on Ubuntu

```bash
cd local-worker
chmod +x install-daemon.sh uninstall-daemon.sh

ATAX_SERVER_URL="https://atax.<your-subdomain>.workers.dev" \
ATAX_WORKER_TOKEN="<your-atax-mcp-or-worker-token>" \
ATAX_WORKER_ID="ubuntu-workstation" \
./install-daemon.sh
```

Pass `--system` if you prefer a system-wide `/etc/systemd/system/atax-local-worker.service` unit.

Check logs:
```bash
journalctl --user -u atax-local-worker.service -f
```

## 3. Disk Deduplication Across Repos

Set `ATAX_PNPM_STORE_DIR` (defaults to `~/.local/share/pnpm/store`) or `ATAX_BUN_CACHE_DIR` so every repository cloned under `ATAX_WORKSPACE_DIR` (`~/atax-workspaces`) shares one deduplicated package store via hard links / `clonefile` instead of duplicating `node_modules`.

## 4. Using from ATAX MCP

Once running, the daemon registers automatically with the ATAX MCP server. Inside **`atax_module_workers`**, you can call:

- `atax_compute_remote_machines_list` — Verify your Intel Mac and Ubuntu machines are online and idle.
- `atax_compute_remote_job_submit` — Run `git checkout`, `install`, `build`, `test`, and `deploy` steps on a specific `workerId` or the first idle machine.
- `atax_compute_remote_job_status` — Read step statuses, exit code, and live streamed logs.
- `atax_compute_remote_job_cancel` — Stop a queued or running job.
