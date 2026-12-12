#!/usr/bin/env bash
# Universal one-command setup & launcher for ATAX Local Compute Worker Daemon.
# Recognizes macOS (Intel x64 Monterey 12.7.6+ & Apple Silicon) and Linux (Ubuntu/Debian/systemd),
# locates Node.js >= 18 and git, clones/updates ATAX if needed, validates the daemon token
# against the ATAX server, installs the background service (launchd or systemd), and verifies
# the machine registers online.
#
# Usage:
#   ./local-worker/setup.sh
#   curl -fsSL https://raw.githubusercontent.com/dinilmusick/ATAX/main/local-worker/setup.sh | bash
#   (Zero manual tokens required: automatically pairs via Google Sign-In / MCP if not yet paired!)

set -euo pipefail

DEFAULT_SERVER_URLS="https://atax.dextro1n1laevo.workers.dev,https://atax.todadjp.workers.dev"
DEFAULT_REPO_URL="https://github.com/dinilmusick/ATAX.git"
TOKEN_FILE="${HOME}/.atax-worker-token"

ATAX_SERVER_URLS="${ATAX_SERVER_URLS:-${ATAX_SERVER_URL:-${DEFAULT_SERVER_URLS}}}"
CUSTOM_SERVER_URLS=""
ATAX_WORKER_TOKEN="${ATAX_WORKER_TOKEN:-}"
TOKEN_EXPLICIT=false
if [[ -n "${ATAX_WORKER_TOKEN}" ]]; then
  TOKEN_EXPLICIT=true
fi
ATAX_WORKER_ID="${ATAX_WORKER_ID:-}"
ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR:-${HOME}/atax-workspaces}"
ATAX_REPO_DIR="${ATAX_REPO_DIR:-}"
SYSTEM_MODE=false
DO_UNINSTALL=false
DO_STATUS=false
DO_PULL=true
DO_REENROLL=false
NO_BROWSER=false
NO_MENUBAR=false

usage() {
  cat <<'EOF'
ATAX Local Compute Worker Setup

Options:
  --token <token>       Optional daemon bearer token (auto-pairs cleanly via browser/MCP if omitted)
  --re-enroll           Force fresh device enrollment even if ~/.atax-worker-token exists
  --no-browser          Do not auto-open browser during pairing (prints pairing code/URL instead)
  --server-url <url>    ATAX Worker URL (repeatable; daemon auto-discovers other Workers from Supabase)
  --server-urls <list>  Comma-separated ATAX Worker URLs (default: both known Workers + Supabase fleet)
  --id <worker-id>      Unique machine ID (default: <hostname>-<os>-<arch>)
  --dir <repo-dir>      Directory where ATAX repo lives / will be cloned (default: ~/ATAX if standalone)
  --workspace <dir>     Sandboxed workspace root for cloned job repos (default: ~/atax-workspaces)
  --system              (Linux) Install system-wide systemd unit instead of user service
  --no-pull             Skip git pull when running from an existing ATAX checkout
  --no-menubar          (macOS) Skip installing Menu Bar controller & Dock/Toolbar toggle apps
  --status              Check daemon service status and live registration on ATAX server
  --uninstall           Stop and remove the background daemon
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --token)
      ATAX_WORKER_TOKEN="${2:-}"
      TOKEN_EXPLICIT=true
      shift 2
      ;;
    --re-enroll)
      DO_REENROLL=true
      shift
      ;;
    --no-browser)
      NO_BROWSER=true
      shift
      ;;
    --server-url)
      if [[ -n "${CUSTOM_SERVER_URLS}" ]]; then
        CUSTOM_SERVER_URLS="${CUSTOM_SERVER_URLS},${2:-}"
      else
        CUSTOM_SERVER_URLS="${2:-}"
      fi
      shift 2
      ;;
    --server-urls)
      CUSTOM_SERVER_URLS="${2:-}"
      shift 2
      ;;
    --id)
      ATAX_WORKER_ID="${2:-}"
      shift 2
      ;;
    --dir)
      ATAX_REPO_DIR="${2:-}"
      shift 2
      ;;
    --workspace)
      ATAX_WORKSPACE_DIR="${2:-}"
      shift 2
      ;;
    --system)
      SYSTEM_MODE=true
      shift
      ;;
    --no-pull)
      DO_PULL=false
      shift
      ;;
    --no-menubar)
      NO_MENUBAR=true
      shift
      ;;
    --status)
      DO_STATUS=true
      shift
      ;;
    --uninstall)
      DO_UNINSTALL=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -n "${CUSTOM_SERVER_URLS}" ]]; then
  ATAX_SERVER_URLS="${CUSTOM_SERVER_URLS}"
fi
# Normalize comma-separated URLs (strip trailing slashes)
IFS=',' read -r -a RAW_URL_ARR <<< "${ATAX_SERVER_URLS}"
SERVER_URL_LIST=()
for u in "${RAW_URL_ARR[@]}"; do
  u="${u// /}"
  u="${u%/}"
  [[ -n "$u" ]] && SERVER_URL_LIST+=("$u")
done
if [[ ${#SERVER_URL_LIST[@]} -eq 0 ]]; then
  echo "Error: At least one ATAX server URL is required." >&2
  exit 1
fi
ATAX_SERVER_URLS="$(IFS=','; echo "${SERVER_URL_LIST[*]}")"
ATAX_SERVER_URL="${SERVER_URL_LIST[0]}"

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"
case "${OS_RAW}" in
  Darwin) OS_LABEL="darwin" ;;
  Linux)  OS_LABEL="linux" ;;
  *)
    echo "Error: Unsupported OS '${OS_RAW}'. Supports macOS (Darwin) and Linux." >&2
    exit 1
    ;;
esac

case "${ARCH_RAW}" in
  x86_64|amd64) ARCH_LABEL="x64" ;;
  arm64|aarch64) ARCH_LABEL="arm64" ;;
  *) ARCH_LABEL="${ARCH_RAW}" ;;
esac

HOST_SHORT="$(hostname -s 2>/dev/null || hostname)"
HOST_SAFE="$(printf '%s' "${HOST_SHORT}" | tr -cs 'A-Za-z0-9._-' '-' | sed 's/^-//; s/-$//')"
if [[ -z "${ATAX_WORKER_ID}" ]]; then
  ATAX_WORKER_ID="${HOST_SAFE}-${OS_LABEL}-${ARCH_LABEL}"
fi

echo "==> Detected machine: ${OS_RAW} (${ARCH_RAW}) -> workerId '${ATAX_WORKER_ID}'"

# Locate Node.js >= 18 across standard and version-manager paths
find_node() {
  local candidates=()
  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    candidates+=("${NODE_BIN}")
  fi
  if command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi
  candidates+=(
    "/usr/local/bin/node"
    "/opt/homebrew/bin/node"
    "/usr/bin/node"
  )
  # Include nvm / fnm / volta installations if present
  local p
  for p in "${HOME}"/.nvm/versions/node/*/bin/node "${HOME}"/.fnm/node-versions/*/installation/bin/node "${HOME}/.volta/bin/node"; do
    [[ -x "$p" ]] && candidates+=("$p")
  done

  local bin major
  for bin in "${candidates[@]}"; do
    if [[ -x "${bin}" ]]; then
      major="$("${bin}" -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)"
      if (( major >= 18 )); then
        echo "${bin}"
        return 0
      fi
    fi
  done
  return 1
}

# Detect if running from inside an existing ATAX repo checkout
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [[ -z "${ATAX_REPO_DIR}" ]]; then
  if [[ -n "${SCRIPT_DIR}" && -f "${SCRIPT_DIR}/atax-local-worker.mjs" && -f "${SCRIPT_DIR}/install-daemon.sh" ]]; then
    ATAX_REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
  elif [[ -f "./local-worker/atax-local-worker.mjs" ]]; then
    ATAX_REPO_DIR="$(pwd)"
  else
    ATAX_REPO_DIR="${HOME}/ATAX"
  fi
fi

if [[ "${DO_UNINSTALL}" == "true" ]]; then
  if [[ -x "${ATAX_REPO_DIR}/local-worker/uninstall-daemon.sh" ]]; then
    if [[ "${OS_RAW}" == "Linux" && "${SYSTEM_MODE}" == "true" ]]; then
      bash "${ATAX_REPO_DIR}/local-worker/uninstall-daemon.sh" --system
    else
      bash "${ATAX_REPO_DIR}/local-worker/uninstall-daemon.sh"
    fi
  elif [[ "${OS_RAW}" == "Darwin" ]]; then
    PLIST_PATH="${HOME}/Library/LaunchAgents/com.atax.local-worker.plist"
    launchctl unload -w "${PLIST_PATH}" 2>/dev/null || true
    rm -f "${PLIST_PATH}"
    echo "Removed ${PLIST_PATH}"
  else
    echo "uninstall-daemon.sh not found in ${ATAX_REPO_DIR}/local-worker" >&2
    exit 1
  fi
  exit 0
fi

# Resolve token from flag/env/saved file
if [[ -z "${ATAX_WORKER_TOKEN}" && -f "${TOKEN_FILE}" ]]; then
  ATAX_WORKER_TOKEN="$(tr -d '[:space:]' < "${TOKEN_FILE}")"
fi

if [[ "${DO_STATUS}" == "true" ]]; then
  echo "==> Service status:"
  if [[ "${OS_RAW}" == "Darwin" ]]; then
    launchctl list | awk '$3 ~ /^com\.atax\.local-worker/ { print; found=1 } END { if (!found) exit 1 }' || echo "  LaunchAgent not loaded"
    [[ -f "${HOME}/Library/Logs/atax-local-worker.log" ]] && tail -n 10 "${HOME}/Library/Logs/atax-local-worker.log" || true
  else
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      systemctl status atax-local-worker.service --no-pager || true
    else
      systemctl --user status atax-local-worker.service --no-pager || true
    fi
  fi
  if [[ -n "${ATAX_WORKER_TOKEN}" ]] && command -v curl >/dev/null 2>&1; then
    for u in "${SERVER_URL_LIST[@]}"; do
      echo "==> Live server registration (${u}/api/local-workers):"
      if curl -fsS -H "Authorization: Bearer ${ATAX_WORKER_TOKEN}" "${u}/api/local-workers"; then
        echo ""
        break
      fi
    done
  fi
  exit 0
fi

if ! command -v git >/dev/null 2>&1; then
  echo "Error: 'git' is required." >&2
  if [[ "${OS_RAW}" == "Darwin" ]]; then
    echo "Install Xcode Command Line Tools: xcode-select --install" >&2
  else
    echo "Install git on Ubuntu/Debian: sudo apt-get update && sudo apt-get install -y git curl" >&2
  fi
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: 'curl' is required." >&2
  exit 1
fi

NODE_BIN="$(find_node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: Node.js >= 18 is required but was not found." >&2
  if [[ "${OS_RAW}" == "Darwin" ]]; then
    echo "Install Node 20 LTS (macOS Monterey Intel compatible): brew install node@20 (or https://nodejs.org)" >&2
  else
    echo "Install Node 20 LTS on Ubuntu/Debian:" >&2
    echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
  fi
  exit 1
fi
echo "==> Using Node.js: ${NODE_BIN} ($("${NODE_BIN}" -v))"

# Clone or update the ATAX repository in ATAX_REPO_DIR before pairing/installing
if [[ -d "${ATAX_REPO_DIR}/.git" ]]; then
  echo "==> Found ATAX repository at ${ATAX_REPO_DIR}"
  if [[ "${DO_PULL}" == "true" ]]; then
    if git -C "${ATAX_REPO_DIR}" diff --quiet && git -C "${ATAX_REPO_DIR}" diff --cached --quiet; then
      echo "==> Pulling latest origin/main..."
      git -C "${ATAX_REPO_DIR}" pull --ff-only origin main || echo "Warning: git pull skipped/failed; continuing with local checkout."
    else
      echo "==> Local modifications detected in ${ATAX_REPO_DIR}; skipping git pull."
    fi
  fi
else
  echo "==> Cloning lightweight ATAX Remote files (local-worker + shared) from ${DEFAULT_REPO_URL} into ${ATAX_REPO_DIR}..."
  mkdir -p "$(dirname "${ATAX_REPO_DIR}")"
  if git clone --depth 1 --filter=blob:none --sparse --branch main --single-branch "${DEFAULT_REPO_URL}" "${ATAX_REPO_DIR}" 2>/dev/null; then
    git -C "${ATAX_REPO_DIR}" sparse-checkout set local-worker shared
  else
    git clone --depth 1 --branch main --single-branch "${DEFAULT_REPO_URL}" "${ATAX_REPO_DIR}"
  fi
fi

LOCAL_WORKER_DIR="${ATAX_REPO_DIR}/local-worker"
if [[ ! -f "${LOCAL_WORKER_DIR}/atax-local-worker.mjs" || ! -f "${LOCAL_WORKER_DIR}/install-daemon.sh" ]]; then
  echo "Error: Missing local-worker files inside ${LOCAL_WORKER_DIR}" >&2
  exit 1
fi
chmod +x "${LOCAL_WORKER_DIR}/install-daemon.sh" "${LOCAL_WORKER_DIR}/uninstall-daemon.sh" "${LOCAL_WORKER_DIR}/setup.sh" "${LOCAL_WORKER_DIR}/worker-ctl.sh" "${LOCAL_WORKER_DIR}/start-worker.sh" "${LOCAL_WORKER_DIR}/stop-worker.sh" "${LOCAL_WORKER_DIR}/macos/install-macos-menubar.sh" 2>/dev/null || true

# Check whether an existing token already authorizes against the fleet; auto-enroll if needed
run_auto_enroll() {
  local enroll_args=(--enroll --token-file "${TOKEN_FILE}")
  if [[ "${NO_BROWSER}" == "true" ]]; then
    enroll_args+=(--no-browser)
  fi
  ATAX_SERVER_URLS="${ATAX_SERVER_URLS}" \
  ATAX_WORKER_ID="${ATAX_WORKER_ID}" \
  "${NODE_BIN}" "${LOCAL_WORKER_DIR}/atax-local-worker.mjs" "${enroll_args[@]}"
  ATAX_WORKER_TOKEN="$(tr -d '[:space:]' < "${TOKEN_FILE}")"
}

if [[ "${DO_REENROLL}" == "true" || -z "${ATAX_WORKER_TOKEN}" ]]; then
  run_auto_enroll
fi

# Persist token securely (0600) so future updates/re-runs start automatically
umask 077
printf '%s\n' "${ATAX_WORKER_TOKEN}" > "${TOKEN_FILE}"
chmod 600 "${TOKEN_FILE}"

# If a daemon is already running, drain active jobs gracefully before reloading
if [[ -f "${LOCAL_WORKER_DIR}/worker-ctl.sh" ]]; then
  ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR}" bash "${LOCAL_WORKER_DIR}/worker-ctl.sh" stop || true
fi

# Pre-flight check against the ATAX server fleet (succeed if any seed Worker is healthy & authorizes token)
echo "==> Verifying server health & daemon token across fleet (${ATAX_SERVER_URLS})..."
HEALTHY_URL=""
SAW_UNAUTHORIZED=false
for u in "${SERVER_URL_LIST[@]}"; do
  if ! curl -fsS --max-time 15 "${u}/health" >/dev/null 2>&1; then
    echo "    Skipping unreachable Worker: ${u}"
    continue
  fi
  AUTH_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 \
    -H "Authorization: Bearer ${ATAX_WORKER_TOKEN}" \
    "${u}/api/local-workers" || echo 000)"
  if [[ "${AUTH_CODE}" == "200" ]]; then
    HEALTHY_URL="${u}"
    break
  elif [[ "${AUTH_CODE}" == "401" ]]; then
    SAW_UNAUTHORIZED=true
  fi
done

if [[ -z "${HEALTHY_URL}" && "${SAW_UNAUTHORIZED}" == "true" && "${TOKEN_EXPLICIT}" == "false" ]]; then
  echo "==> Stored token in ${TOKEN_FILE} was rejected (401); starting automatic re-enrollment..."
  run_auto_enroll
  for u in "${SERVER_URL_LIST[@]}"; do
    AUTH_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 \
      -H "Authorization: Bearer ${ATAX_WORKER_TOKEN}" \
      "${u}/api/local-workers" || echo 000)"
    if [[ "${AUTH_CODE}" == "200" ]]; then
      HEALTHY_URL="${u}"
      break
    fi
  done
fi

if [[ -z "${HEALTHY_URL}" ]]; then
  if [[ "${SAW_UNAUTHORIZED}" == "true" ]]; then
    echo "Error: Token rejected (HTTP 401) by ATAX server." >&2
  else
    echo "Error: Could not reach any healthy ATAX Worker in (${ATAX_SERVER_URLS})." >&2
  fi
  exit 1
fi
echo "==> Connected to healthy ATAX Worker: ${HEALTHY_URL}"

# Install and start the OS-native daemon
echo "==> Installing background service..."
INSTALL_ARGS=()
if [[ "${OS_RAW}" == "Linux" && "${SYSTEM_MODE}" == "true" ]]; then
  INSTALL_ARGS+=(--system)
fi

NODE_BIN="${NODE_BIN}" \
ATAX_SERVER_URL="${HEALTHY_URL}" \
ATAX_SERVER_URLS="${ATAX_SERVER_URLS}" \
ATAX_WORKER_TOKEN="${ATAX_WORKER_TOKEN}" \
ATAX_WORKER_ID="${ATAX_WORKER_ID}" \
ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR}" \
bash "${LOCAL_WORKER_DIR}/install-daemon.sh" "${INSTALL_ARGS[@]}"

if [[ "${OS_RAW}" == "Darwin" && "${NO_MENUBAR}" == "false" && -x "${LOCAL_WORKER_DIR}/macos/install-macos-menubar.sh" ]]; then
  ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR}" bash "${LOCAL_WORKER_DIR}/macos/install-macos-menubar.sh" || true
fi

# Verify live registration with the ATAX server
echo "==> Waiting for '${ATAX_WORKER_ID}' to appear online via ${HEALTHY_URL}..."
VERIFIED=false
for _ in 1 2 3 4 5 6 7 8 9 10; do
  RESP="$(curl -fsS --max-time 10 \
    -H "Authorization: Bearer ${ATAX_WORKER_TOKEN}" \
    "${HEALTHY_URL}/api/local-workers" || true)"
  if "${NODE_BIN}" -e '
    const data = JSON.parse(process.argv[1] || "{}");
    const id = process.argv[2];
    const w = (data.workers || []).find((x) => x.worker_id === id && x.online);
    if (w) {
      console.log(JSON.stringify(w, null, 2));
      process.exit(0);
    }
    process.exit(1);
  ' "${RESP}" "${ATAX_WORKER_ID}" 2>/dev/null; then
    VERIFIED=true
    break
  fi
  sleep 1
done

if [[ "${VERIFIED}" == "true" ]]; then
  echo "==> Success! Machine '${ATAX_WORKER_ID}' is registered and online."
  echo "    Seed fleet:     ${ATAX_SERVER_URLS}"
  echo "    Workspace root: ${ATAX_WORKSPACE_DIR}"
  echo "    Token saved:    ${TOKEN_FILE}"
else
  echo "Warning: Daemon was installed, but '${ATAX_WORKER_ID}' did not appear online within 10s." >&2
  echo "Check logs:" >&2
  if [[ "${OS_RAW}" == "Darwin" ]]; then
    echo "  tail -n 50 ${HOME}/Library/Logs/atax-local-worker.log ${HOME}/Library/Logs/atax-local-worker.err.log" >&2
  else
    echo "  journalctl --user -u atax-local-worker.service -n 50 --no-pager" >&2
  fi
  exit 1
fi
