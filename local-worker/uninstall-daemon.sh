#!/usr/bin/env bash
# Stops and removes the ATAX Local Compute Worker daemon on macOS or Ubuntu/Linux.

set -euo pipefail

OS_NAME="$(uname -s)"

if [[ "${OS_NAME}" == "Darwin" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -x "${SCRIPT_DIR}/macos/install-macos-menubar.sh" ]]; then
    bash "${SCRIPT_DIR}/macos/install-macos-menubar.sh" --uninstall || true
  fi
  PLIST_PATH="${HOME}/Library/LaunchAgents/com.atax.local-worker.plist"
  if [[ -f "${PLIST_PATH}" ]]; then
    launchctl unload -w "${PLIST_PATH}" 2>/dev/null || true
    rm -f "${PLIST_PATH}"
    echo "Removed macOS LaunchAgent: ${PLIST_PATH}"
  else
    echo "No macOS LaunchAgent found at ${PLIST_PATH}"
  fi
  exit 0
fi

if [[ "${OS_NAME}" == "Linux" ]]; then
  SERVICE_NAME="atax-local-worker.service"
  if [[ "${1:-}" == "--system" ]]; then
    sudo systemctl disable --now "${SERVICE_NAME}" 2>/dev/null || true
    sudo rm -f "/etc/systemd/system/${SERVICE_NAME}"
    sudo systemctl daemon-reload
    echo "Removed system systemd service: ${SERVICE_NAME}"
  else
    systemctl --user disable --now "${SERVICE_NAME}" 2>/dev/null || true
    rm -f "${HOME}/.config/systemd/user/${SERVICE_NAME}"
    systemctl --user daemon-reload 2>/dev/null || true
    echo "Removed user systemd service: ${SERVICE_NAME}"
  fi
  exit 0
fi

echo "Unsupported OS: ${OS_NAME}" >&2
exit 1
