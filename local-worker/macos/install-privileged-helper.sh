#!/usr/bin/env bash
# Optional narrowly scoped macOS Privileged Helper installer / upgrader / uninstaller.
# Supports Intel (x64) and Apple Silicon (arm64).
#
# Security design:
# - Installs a LaunchDaemon (com.atax.remote-helper) listening ONLY on a 0o600 Unix socket
#   with a generated 256-bit HMAC IPC token.
# - NEVER exposes an arbitrary root shell.
# - Preserves existing com.atax.local-worker LaunchAgent, device token, worker ID, and workspace.
#
# Usage:
#   sudo ./install-privileged-helper.sh [--uninstall]

set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This script is for macOS only." >&2
  exit 1
fi

LABEL="com.atax.remote-helper"
PLIST_PATH="/Library/LaunchDaemons/${LABEL}.plist"
SOCKET_PATH="/var/run/atax-remote-helper.sock"
ETC_DIR="/etc/atax-remote"
TOKEN_FILE="${ETC_DIR}/helper.token"
TARGET_USER="${SUDO_USER:-${USER}}"
TARGET_HOME="$(eval echo "~${TARGET_USER}")"
USER_TOKEN_FILE="${TARGET_HOME}/.atax-helper-token"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout system "${PLIST_PATH}" 2>/dev/null || launchctl unload -w "${PLIST_PATH}" 2>/dev/null || true
  rm -f "${PLIST_PATH}" "${SOCKET_PATH}" "${TOKEN_FILE}" "${USER_TOKEN_FILE}"
  echo "Uninstalled ATAX Remote privileged helper (${LABEL}). User LaunchAgent and workspace preserved."
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER_SCRIPT="$(cd "${SCRIPT_DIR}/.." && pwd)/macos-privileged-helper.mjs"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node (>= 18) not found in PATH." >&2
  exit 1
fi

mkdir -p "${ETC_DIR}"
chmod 700 "${ETC_DIR}"

if [[ ! -f "${TOKEN_FILE}" ]]; then
  "${NODE_BIN}" -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > "${TOKEN_FILE}"
fi
chmod 600 "${TOKEN_FILE}"

# Copy token to owning user's home with 0600 permissions for authenticated local IPC
cp "${TOKEN_FILE}" "${USER_TOKEN_FILE}"
chown "${TARGET_USER}" "${USER_TOKEN_FILE}"
chmod 600 "${USER_TOKEN_FILE}"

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
    <string>${HELPER_SCRIPT}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ATAX_HELPER_SOCKET</key>
    <string>${SOCKET_PATH}</string>
    <key>ATAX_HELPER_TOKEN_FILE</key>
    <string>${TOKEN_FILE}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/atax-remote-helper.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/atax-remote-helper.err.log</string>
</dict>
</plist>
EOF

chmod 644 "${PLIST_PATH}"
chown root:wheel "${PLIST_PATH}"

launchctl bootout system "${PLIST_PATH}" 2>/dev/null || launchctl unload "${PLIST_PATH}" 2>/dev/null || true
launchctl bootstrap system "${PLIST_PATH}" 2>/dev/null || launchctl load -w "${PLIST_PATH}"

echo "Installed and started ATAX Remote privileged helper (${LABEL}) on $(uname -m)."
echo "  Socket: ${SOCKET_PATH} (0600, HMAC-authenticated)"
echo "  Note: Root privileges do NOT grant macOS Full Disk Access or TCC permissions."
echo "  Existing com.atax.local-worker LaunchAgent, token, and workspace were preserved."
