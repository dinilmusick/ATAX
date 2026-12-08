# ATAX Local Compute Worker Daemon

Run your own **macOS** (including **2014 Intel i5 running macOS Monterey 12.7.6**) and **Ubuntu** machines as background compute daemons for ATAX—no port forwarding, no public SSH exposure, and no third-party cloud credentials required.

This plugs into ATAX's existing provider/environment architecture as the canonical **`local_daemon`** provider (`local_daemon:local_macos_intel` and `local_daemon:local_ubuntu_linux`) alongside Google Cloud Shell and GitHub CI, and exposes its operations automatically inside **`atax_module_workers`**.

## Requirements

- **Zero npm dependencies** (pure Node.js ESM using built-in `fetch`).
- **Node.js 18 or 20 LTS** (recommended for macOS Monterey 12.7.6 Intel x64; Node 18+ works on Ubuntu).
- **`git`** installed in `PATH` (plus `pnpm`, `npm`, or `bun` as needed by your projects).

## 1. Install on macOS Monterey 12.7.6 (Intel Mac)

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

- `atax_compute_local_workers_list` — Verify your Intel Mac and Ubuntu machines are online and idle.
- `atax_compute_local_job_submit` — Run `git checkout`, `install`, `build`, `test`, and `deploy` steps on a specific `workerId` or the first idle machine.
- `atax_compute_local_job_status` — Read step statuses, exit code, and live streamed logs.
- `atax_compute_local_job_cancel` — Stop a queued or running job.
