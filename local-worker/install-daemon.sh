#!/usr/bin/env bash
# Cross-platform daemon installer for ATAX Local Compute Worker.
# Supports:
#   - macOS (Intel x64 macOS Monterey 12.7.6+ and Apple Silicon) via launchd LaunchAgent
#   - Ubuntu / Linux via systemd user service (default) or --system service
#
# Usage:
#   ATAX_SERVER_URL="https://atax.<your-domain>.workers.dev" \
#   ATAX_WORKER_TOKEN="<your-token>" \
#   ATAX_WORKER_ID="intel-mac-monterey" \
#   ./install-daemon.sh [--system]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_SCRIPT="${SCRIPT_DIR}/atax-local-worker.mjs"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node (>= 18) not found in PATH. Install Node 18 or 20 LTS first." >&2
  exit 1
fi

NODE_MAJOR="$("${NODE_BIN}" -p "process.versions.node.split('.')[0]")"
if (( NODE_MAJOR < 18 )); then
  echo "Error: Node.js >= 18 is required (found v$("${NODE_BIN}" -v))." >&2
  echo "On macOS Monterey 12.7.6 (Intel x64), Node 18 or 20 LTS is recommended." >&2
  exit 1
fi

ATAX_SERVER_URLS="${ATAX_SERVER_URLS:-${ATAX_SERVER_URL:-}}"
if [[ -z "${ATAX_SERVER_URLS}" ]]; then
  echo "Error: ATAX_SERVER_URLS or ATAX_SERVER_URL is required (e.g. https://atax.<subdomain>.workers.dev)." >&2
  exit 1
fi
ATAX_SERVER_URL="${ATAX_SERVER_URL:-${ATAX_SERVER_URLS%%,*}}"

ATAX_WORKER_TOKEN="${ATAX_WORKER_TOKEN:-}"
ATAX_WORKER_ID="${ATAX_WORKER_ID:-$(hostname -s 2>/dev/null || hostname)}"
ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR:-${HOME}/atax-workspaces}"
ATAX_PNPM_STORE_DIR="${ATAX_PNPM_STORE_DIR:-${HOME}/.local/share/pnpm/store}"
ATAX_BUN_CACHE_DIR="${ATAX_BUN_CACHE_DIR:-${HOME}/.bun/install/cache}"
ATAX_POLL_INTERVAL_MS="${ATAX_POLL_INTERVAL_MS:-3000}"
ATAX_SUPABASE_URL="${ATAX_SUPABASE_URL:-${SUPABASE_URL:-}}"
ATAX_SUPABASE_ANON_KEY="${ATAX_SUPABASE_ANON_KEY:-${SUPABASE_ANON_KEY:-}}"
ATAX_AUTO_UPDATE="${ATAX_AUTO_UPDATE:-true}"
ATAX_UPDATE_CHANNEL="${ATAX_UPDATE_CHANNEL:-stable}"

mkdir -p "${ATAX_WORKSPACE_DIR}"
rm -f "${ATAX_WORKSPACE_DIR}/.atax-worker-drain"

OS_NAME="$(uname -s)"

if [[ "${OS_NAME}" == "Darwin" ]]; then
  LABEL="com.atax.local-worker"
  PLIST_DIR="${HOME}/Library/LaunchAgents"
  PLIST_PATH="${PLIST_DIR}/${LABEL}.plist"
  LOG_DIR="${HOME}/Library/Logs"
  mkdir -p "${PLIST_DIR}" "${LOG_DIR}"

  NODE_DIR="$(dirname "${NODE_BIN}")"
  SAFE_PATH="${NODE_DIR}:${HOME}/.local/share/pnpm:${HOME}/.bun/bin:${HOME}/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

  cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${WORKER_SCRIPT}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${SAFE_PATH}</string>
    <key>ATAX_SERVER_URL</key>
    <string>${ATAX_SERVER_URL}</string>
    <key>ATAX_SERVER_URLS</key>
    <string>${ATAX_SERVER_URLS}</string>
    <key>ATAX_WORKER_TOKEN</key>
    <string>${ATAX_WORKER_TOKEN}</string>
    <key>ATAX_WORKER_ID</key>
    <string>${ATAX_WORKER_ID}</string>
    <key>ATAX_WORKSPACE_DIR</key>
    <string>${ATAX_WORKSPACE_DIR}</string>
    <key>ATAX_PNPM_STORE_DIR</key>
    <string>${ATAX_PNPM_STORE_DIR}</string>
    <key>ATAX_BUN_CACHE_DIR</key>
    <string>${ATAX_BUN_CACHE_DIR}</string>
    <key>ATAX_POLL_INTERVAL_MS</key>
    <string>${ATAX_POLL_INTERVAL_MS}</string>
    <key>ATAX_SUPABASE_URL</key>
    <string>${ATAX_SUPABASE_URL}</string>
    <key>ATAX_SUPABASE_ANON_KEY</key>
    <string>${ATAX_SUPABASE_ANON_KEY}</string>
    <key>ATAX_AUTO_UPDATE</key>
    <string>${ATAX_AUTO_UPDATE}</string>
    <key>ATAX_UPDATE_CHANNEL</key>
    <string>${ATAX_UPDATE_CHANNEL}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${ATAX_WORKSPACE_DIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ExitTimeOut</key>
  <integer>3600</integer>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/atax-local-worker.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/atax-local-worker.err.log</string>
</dict>
</plist>
EOF

  chmod 600 "${PLIST_PATH}"
  # Compatible with macOS Monterey 12.7.6 (Intel x64) and newer macOS releases
  launchctl unload "${PLIST_PATH}" 2>/dev/null || true
  launchctl load -w "${PLIST_PATH}"

  echo "Installed and started macOS LaunchAgent: ${LABEL}"
  echo "  Plist: ${PLIST_PATH}"
  echo "  Logs:  tail -f ${LOG_DIR}/atax-local-worker.log"
  exit 0
fi

if [[ "${OS_NAME}" == "Linux" ]]; then
  SYSTEM_MODE=false
  if [[ "${1:-}" == "--system" ]]; then
    SYSTEM_MODE=true
  fi

  SERVICE_NAME="atax-local-worker.service"
  NODE_DIR="$(dirname "${NODE_BIN}")"
  SAFE_PATH="${NODE_DIR}:${HOME}/.local/share/pnpm:${HOME}/.bun/bin:${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin"

  UNIT_CONTENT="[Unit]
Description=ATAX Local Compute Worker Daemon (${ATAX_WORKER_ID})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${ATAX_WORKSPACE_DIR}
Environment=PATH=${SAFE_PATH}
Environment=ATAX_SERVER_URL=${ATAX_SERVER_URL}
Environment=ATAX_SERVER_URLS=${ATAX_SERVER_URLS}
Environment=ATAX_WORKER_TOKEN=${ATAX_WORKER_TOKEN}
Environment=ATAX_WORKER_ID=${ATAX_WORKER_ID}
Environment=ATAX_WORKSPACE_DIR=${ATAX_WORKSPACE_DIR}
Environment=ATAX_PNPM_STORE_DIR=${ATAX_PNPM_STORE_DIR}
Environment=ATAX_BUN_CACHE_DIR=${ATAX_BUN_CACHE_DIR}
Environment=ATAX_POLL_INTERVAL_MS=${ATAX_POLL_INTERVAL_MS}
Environment=ATAX_SUPABASE_URL=${ATAX_SUPABASE_URL}
Environment=ATAX_SUPABASE_ANON_KEY=${ATAX_SUPABASE_ANON_KEY}
Environment=ATAX_AUTO_UPDATE=${ATAX_AUTO_UPDATE}
Environment=ATAX_UPDATE_CHANNEL=${ATAX_UPDATE_CHANNEL}
ExecStart=${NODE_BIN} ${WORKER_SCRIPT}
Restart=always
RestartSec=5
TimeoutStopSec=3600

[Install]
WantedBy=default.target
"

  if [[ "${SYSTEM_MODE}" == "true" ]]; then
    UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}"
    printf "%s\n" "${UNIT_CONTENT}" | sed "s/WantedBy=default.target/WantedBy=multi-user.target/; s/\[Service\]/[Service]\nUser=${USER}/" | sudo tee "${UNIT_PATH}" > /dev/null
    sudo chmod 600 "${UNIT_PATH}"
    sudo systemctl daemon-reload
    sudo systemctl enable --now "${SERVICE_NAME}"
    echo "Installed and started system systemd service: ${SERVICE_NAME}"
    echo "  Logs: sudo journalctl -u ${SERVICE_NAME} -f"
  else
    UNIT_DIR="${HOME}/.config/systemd/user"
    UNIT_PATH="${UNIT_DIR}/${SERVICE_NAME}"
    mkdir -p "${UNIT_DIR}"
    printf "%s\n" "${UNIT_CONTENT}" > "${UNIT_PATH}"
    chmod 600 "${UNIT_PATH}"
    systemctl --user daemon-reload
    systemctl --user enable --now "${SERVICE_NAME}"
    if command -v loginctl >/dev/null 2>&1; then
      loginctl enable-linger "${USER}" 2>/dev/null || true
    fi
    echo "Installed and started user systemd service: ${SERVICE_NAME}"
    echo "  Logs: journalctl --user -u ${SERVICE_NAME} -f"
  fi
  exit 0
fi

echo "Unsupported OS: ${OS_NAME}. Run directly with: node ${WORKER_SCRIPT}" >&2
exit 1
