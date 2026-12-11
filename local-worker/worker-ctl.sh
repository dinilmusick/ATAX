#!/usr/bin/env bash
# Easy start / graceful-stop / restart / status / logs controller for ATAX Local Compute Worker.
# When stopping, waits for any in-flight task to finish completely (never killing it abruptly)
# unless --force is explicitly passed.
#
# Usage:
#   ./local-worker/worker-ctl.sh start
#   ./local-worker/worker-ctl.sh stop [--force] [--timeout <seconds>]
#   ./local-worker/worker-ctl.sh restart
#   ./local-worker/worker-ctl.sh status
#   ./local-worker/worker-ctl.sh logs [-f]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS_NAME="$(uname -s)"
LOG_DIR="${HOME}/Library/Logs"
SERVICE_NAME="atax-local-worker.service"
TOKEN_FILE="${HOME}/.atax-worker-token"

REMOTE_PLIST="${HOME}/Library/LaunchAgents/com.atax.remote.plist"
LEGACY_PLIST="${HOME}/Library/LaunchAgents/com.atax.local-worker.plist"

read_plist_env() {
  local plist_file="$1"
  local key="$2"
  [[ -f "${plist_file}" ]] || return 1
  if [[ -x "/usr/libexec/PlistBuddy" ]]; then
    /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:${key}" "${plist_file}" 2>/dev/null || return 1
    return 0
  fi
  return 1
}

read_plist_prop() {
  local plist_file="$1"
  local key="$2"
  [[ -f "${plist_file}" ]] || return 1
  if [[ -x "/usr/libexec/PlistBuddy" ]]; then
    /usr/libexec/PlistBuddy -c "Print :${key}" "${plist_file}" 2>/dev/null || return 1
    return 0
  fi
  return 1
}

if [[ -n "${ATAX_LAUNCHD_LABEL:-}" ]]; then
  LABEL="${ATAX_LAUNCHD_LABEL}"
elif [[ "${OS_NAME}" == "Darwin" && -f "${REMOTE_PLIST}" ]]; then
  LABEL="com.atax.remote"
elif [[ "${OS_NAME}" == "Darwin" && -f "${LEGACY_PLIST}" ]]; then
  LABEL="com.atax.local-worker"
else
  LABEL="com.atax.remote"
fi
PLIST_PATH="${HOME}/Library/LaunchAgents/${LABEL}.plist"

PLIST_WORKSPACE_DIR="$(read_plist_env "${PLIST_PATH}" "ATAX_WORKSPACE_DIR" || true)"
ATAX_WORKSPACE_DIR="${ATAX_WORKSPACE_DIR:-${PLIST_WORKSPACE_DIR:-${HOME}/atax-workspaces}}"
ATAX_SERVER_URL="${ATAX_SERVER_URL:-https://atax.dextro1n1laevo.workers.dev}"
ATAX_SERVER_URLS="${ATAX_SERVER_URLS:-https://atax.dextro1n1laevo.workers.dev,https://atax.todadjp.workers.dev}"

if [[ "${LABEL}" == "com.atax.remote" ]]; then
  DEFAULT_DRAIN_NAME=".atax-remote-drain"
  DEFAULT_PID_NAME=".atax-remote.pid"
  DEFAULT_STATE_NAME=".atax-remote-state.json"
  DEFAULT_OUT_LOG="${LOG_DIR}/atax-remote.log"
  DEFAULT_ERR_LOG="${LOG_DIR}/atax-remote.err.log"
else
  DEFAULT_DRAIN_NAME=".atax-worker-drain"
  DEFAULT_PID_NAME=".atax-worker.pid"
  DEFAULT_STATE_NAME=".atax-worker-state.json"
  DEFAULT_OUT_LOG="${LOG_DIR}/atax-local-worker.log"
  DEFAULT_ERR_LOG="${LOG_DIR}/atax-local-worker.err.log"
fi

PLIST_DRAIN_FILE="$(read_plist_env "${PLIST_PATH}" "ATAX_DRAIN_FILE" || true)"
PLIST_PID_FILE="$(read_plist_env "${PLIST_PATH}" "ATAX_PID_FILE" || true)"
PLIST_STATE_FILE="$(read_plist_env "${PLIST_PATH}" "ATAX_STATE_FILE" || true)"
PLIST_OUT_LOG="$(read_plist_prop "${PLIST_PATH}" "StandardOutPath" || true)"
PLIST_ERR_LOG="$(read_plist_prop "${PLIST_PATH}" "StandardErrorPath" || true)"

DRAIN_FILE="${ATAX_DRAIN_FILE:-${PLIST_DRAIN_FILE:-${ATAX_WORKSPACE_DIR}/${DEFAULT_DRAIN_NAME}}}"
PID_FILE="${ATAX_PID_FILE:-${PLIST_PID_FILE:-${ATAX_WORKSPACE_DIR}/${DEFAULT_PID_NAME}}}"
STATE_FILE="${ATAX_STATE_FILE:-${PLIST_STATE_FILE:-${ATAX_WORKSPACE_DIR}/${DEFAULT_STATE_NAME}}}"
OUT_LOG="${PLIST_OUT_LOG:-${DEFAULT_OUT_LOG}}"
ERR_LOG="${PLIST_ERR_LOG:-${DEFAULT_ERR_LOG}}"

SYSTEM_MODE=false
FORCE_STOP=false
FOLLOW_LOGS=false
WAIT_TIMEOUT_SEC=0 # 0 = wait as long as needed for active job to finish

CMD="${1:-status}"
if [[ $# -gt 0 ]]; then
  shift
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --system)
      SYSTEM_MODE=true
      shift
      ;;
    --force|-f)
      FORCE_STOP=true
      FOLLOW_LOGS=true
      shift
      ;;
    --follow)
      FOLLOW_LOGS=true
      shift
      ;;
    --timeout)
      WAIT_TIMEOUT_SEC="${2:-0}"
      shift 2
      ;;
    --workspace)
      ATAX_WORKSPACE_DIR="${2:-${ATAX_WORKSPACE_DIR}}"
      DRAIN_FILE="${ATAX_WORKSPACE_DIR}/${DEFAULT_DRAIN_NAME}"
      PID_FILE="${ATAX_WORKSPACE_DIR}/${DEFAULT_PID_NAME}"
      STATE_FILE="${ATAX_WORKSPACE_DIR}/${DEFAULT_STATE_NAME}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
ATAX Local Compute Worker Control

Commands:
  start                Start the background worker daemon
  stop [--force]       Gracefully drain active tasks, then stop the daemon (use --force to abort immediately)
  restart              Gracefully stop, then start the daemon
  status               Show service status, active task state, and live server registration
  logs [--follow]      Show daemon logs (pass --follow / -f to stream)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

find_node() {
  local bin
  for bin in "$(command -v node 2>/dev/null || true)" /usr/local/bin/node /opt/homebrew/bin/node /usr/bin/node \
    "${HOME}"/.nvm/versions/node/*/bin/node "${HOME}"/.fnm/node-versions/*/installation/bin/node "${HOME}/.volta/bin/node"; do
    [[ -n "$bin" && -x "$bin" ]] && { echo "$bin"; return 0; }
  done
  return 1
}

read_pid() {
  if [[ -f "${PID_FILE}" ]]; then
    local p
    p="$(tr -d '[:space:]' < "${PID_FILE}" 2>/dev/null || true)"
    if [[ "${p}" =~ ^[0-9]+$ ]] && kill -0 "${p}" 2>/dev/null; then
      echo "${p}"
      return 0
    fi
  fi
  return 1
}

service_installed() {
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    [[ -f "${PLIST_PATH}" ]]
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      [[ -f "/etc/systemd/system/${SERVICE_NAME}" ]]
    else
      [[ -f "${HOME}/.config/systemd/user/${SERVICE_NAME}" ]]
    fi
  else
    return 1
  fi
}

service_running() {
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    local line
    line="$(launchctl list 2>/dev/null | awk -v label="${LABEL}" '$3 == label && $1 ~ /^[0-9]+$/ { print }' || true)"
    [[ -n "${line}" ]] && return 0
    read_pid >/dev/null 2>&1 && return 0
    return 1
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      systemctl is-active --quiet "${SERVICE_NAME}" 2>/dev/null
    else
      systemctl --user is-active --quiet "${SERVICE_NAME}" 2>/dev/null
    fi
  else
    return 1
  fi
}

read_state_field() {
  local field="$1"
  local node_bin
  node_bin="$(find_node || true)"
  if [[ -z "${node_bin}" || ! -f "${STATE_FILE}" ]]; then
    return 0
  fi
  "${node_bin}" -e '
    const fs = require("node:fs");
    try {
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const v = data[process.argv[2]];
      if (v !== undefined && v !== null) process.stdout.write(String(v));
    } catch {}
  ' "${STATE_FILE}" "${field}" 2>/dev/null || true
}

start_service() {
  rm -f "${DRAIN_FILE}"

  if ! service_installed; then
    echo "Worker service is not installed yet; running setup.sh..."
    exec bash "${SCRIPT_DIR}/setup.sh" --no-pull
  fi

  if service_running; then
    local pid status
    pid="$(read_pid || true)"
    status="$(read_state_field status)"
    if [[ "${status}" == "stopping" || "${status}" == "offline" ]]; then
      for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
        if ! service_running; then
          break
        fi
        sleep 1
      done
    fi
    if service_running; then
      pid="$(read_pid || true)"
      status="$(read_state_field status)"
      echo "ATAX local worker is already running${pid:+ (pid ${pid})}${status:+ [status: ${status}]}."
      return 0
    fi
  fi

  echo "==> Starting ATAX local worker..."
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    local uid
    uid="$(id -u)"
    if launchctl print "gui/${uid}/${LABEL}" >/dev/null 2>&1; then
      launchctl kickstart "gui/${uid}/${LABEL}"
    else
      launchctl bootstrap "gui/${uid}" "${PLIST_PATH}" 2>/dev/null || launchctl load -w "${PLIST_PATH}"
    fi
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      sudo systemctl start "${SERVICE_NAME}"
    else
      systemctl --user start "${SERVICE_NAME}"
    fi
  fi

  for _ in 1 2 3 4 5 6 7 8 9 10; do
    local st
    st="$(read_state_field status)"
    if [[ "${st}" == "idle" || "${st}" == "busy" ]]; then
      local wid pid
      wid="$(read_state_field workerId)"
      pid="$(read_pid || true)"
      echo "==> Started ATAX local worker${wid:+ '${wid}'}${pid:+ (pid ${pid})} [status: ${st}]."
      return 0
    fi
    sleep 1
  done

  echo "==> Service start requested. Run '$0 status' to inspect registration."
}

stop_service() {
  if ! service_running; then
    rm -f "${DRAIN_FILE}"
    echo "ATAX local worker is already stopped."
    return 0
  fi

  if [[ "${FORCE_STOP}" != "true" ]]; then
    mkdir -p "${ATAX_WORKSPACE_DIR}"
    touch "${DRAIN_FILE}"
    local pid
    pid="$(read_pid || true)"
    if [[ -n "${pid}" ]]; then
      kill -USR1 "${pid}" 2>/dev/null || true
    fi

    echo "==> Graceful stop requested; waiting for active tasks to finish (use --force to abort immediately)..."
    local started_at now elapsed last_msg=""
    started_at="$(date +%s)"
    while service_running; do
      local st job_id
      st="$(read_state_field status)"
      job_id="$(read_state_field currentJobId)"

      if [[ "${st}" == "drained" || "${st}" == "offline" ]]; then
        break
      fi
      if ! read_pid >/dev/null 2>&1 && [[ -z "${job_id}" ]]; then
        break
      fi

      local msg="    waiting... status=${st:-unknown}${job_id:+ job=${job_id}}"
      if [[ "${msg}" != "${last_msg}" ]]; then
        echo "${msg}"
        last_msg="${msg}"
      fi

      if (( WAIT_TIMEOUT_SEC > 0 )); then
        now="$(date +%s)"
        elapsed=$(( now - started_at ))
        if (( elapsed >= WAIT_TIMEOUT_SEC )); then
          echo "Error: Timed out after ${WAIT_TIMEOUT_SEC}s waiting for job ${job_id:-active} to finish." >&2
          echo "Leaving worker running so the task is not aborted. Re-run with --force to abort." >&2
          exit 1
        fi
      fi
      sleep 1
    done
    echo "==> Active tasks finished and worker drained."
  else
    echo "==> Force stopping ATAX local worker..."
  fi

  if [[ "${OS_NAME}" == "Darwin" ]]; then
    local uid pid did_bootout=false
    uid="$(id -u)"
    pid="$(read_pid || true)"
    if launchctl print "gui/${uid}/${LABEL}" >/dev/null 2>&1; then
      launchctl bootout "gui/${uid}/${LABEL}" 2>/dev/null || launchctl unload "${PLIST_PATH}" 2>/dev/null || true
      did_bootout=true
    elif [[ -f "${PLIST_PATH}" ]]; then
      launchctl unload "${PLIST_PATH}" 2>/dev/null || true
      did_bootout=true
    fi
    if [[ "${did_bootout}" != "true" && -n "${pid}" ]]; then
      kill -TERM "${pid}" 2>/dev/null || true
    fi
    if [[ -n "${pid}" ]]; then
      local stop_wait=0
      while kill -0 "${pid}" 2>/dev/null && (( stop_wait < 40 )); do
        sleep 0.5
        stop_wait=$(( stop_wait + 1 ))
      done
      if kill -0 "${pid}" 2>/dev/null && [[ "${FORCE_STOP}" == "true" ]]; then
        kill -TERM "${pid}" 2>/dev/null || true
        sleep 1
      fi
    fi
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      sudo systemctl stop "${SERVICE_NAME}"
    else
      systemctl --user stop "${SERVICE_NAME}"
    fi
  fi

  rm -f "${DRAIN_FILE}"
  echo "==> ATAX local worker stopped."
}

show_status() {
  echo "==> Service status (${OS_NAME}):"
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    if [[ -f "${PLIST_PATH}" ]]; then
      echo "  Plist:   ${PLIST_PATH}"
    else
      echo "  Plist:   not installed"
    fi
    local lline
    lline="$(launchctl list 2>/dev/null | awk -v label="${LABEL}" '$3 == label { print }' || true)"
    echo "  Launchd: ${lline:-not loaded}"
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      systemctl status "${SERVICE_NAME}" --no-pager || true
    else
      systemctl --user status "${SERVICE_NAME}" --no-pager || true
    fi
  fi

  local pid
  pid="$(read_pid || true)"
  echo "  PID:     ${pid:-not running}"

  if [[ -f "${STATE_FILE}" ]]; then
    echo "==> Local worker state (${STATE_FILE}):"
    cat "${STATE_FILE}"
  fi

  if [[ -f "${TOKEN_FILE}" ]] && command -v curl >/dev/null 2>&1; then
    local tok urls_csv
    tok="$(tr -d '[:space:]' < "${TOKEN_FILE}")"
    urls_csv="$(read_state_field serverUrls)"
    if [[ -z "${urls_csv}" ]]; then
      urls_csv="${ATAX_SERVER_URLS}"
    else
      local node_bin
      node_bin="$(find_node || true)"
      if [[ -n "${node_bin}" && -f "${STATE_FILE}" ]]; then
        urls_csv="$("${node_bin}" -e 'const fs=require("node:fs");try{const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write((d.serverUrls||[]).join(","));}catch{}' "${STATE_FILE}" 2>/dev/null || echo "${ATAX_SERVER_URLS}")"
      fi
    fi
    if [[ -n "${tok}" ]]; then
      IFS=',' read -r -a url_arr <<< "${urls_csv}"
      for u in "${url_arr[@]}"; do
        u="${u// /}"
        u="${u%/}"
        [[ -z "$u" ]] && continue
        local resp
        resp="$(curl -fsS --max-time 10 -H "Authorization: Bearer ${tok}" "${u}/api/local-workers" 2>/dev/null || true)"
        if [[ -n "${resp}" ]]; then
          echo "==> Server registration (${u}/api/local-workers):"
          echo "${resp}"
          break
        fi
      done
    fi
  fi
}

show_logs() {
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    local out_log="${OUT_LOG}"
    local err_log="${ERR_LOG}"
    if [[ "${FOLLOW_LOGS}" == "true" ]]; then
      tail -n 50 -f "${out_log}" "${err_log}"
    else
      [[ -f "${out_log}" ]] && tail -n 50 "${out_log}" || echo "No stdout log yet."
      if [[ -s "${err_log}" ]]; then
        echo "--- stderr ---"
        tail -n 30 "${err_log}"
      fi
    fi
  elif [[ "${OS_NAME}" == "Linux" ]]; then
    local args=(--no-pager -n 50)
    [[ "${FOLLOW_LOGS}" == "true" ]] && args=(-f)
    if [[ "${SYSTEM_MODE}" == "true" ]]; then
      sudo journalctl -u "${SERVICE_NAME}" "${args[@]}"
    else
      journalctl --user -u "${SERVICE_NAME}" "${args[@]}"
    fi
  fi
}

case "${CMD}" in
  start)
    start_service
    ;;
  stop)
    stop_service
    ;;
  restart)
    stop_service
    start_service
    ;;
  status)
    show_status
    ;;
  logs)
    show_logs
    ;;
  *)
    echo "Unknown command: ${CMD} (expected: start | stop | restart | status | logs)" >&2
    exit 1
    ;;
esac
