#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UI_SCRIPT="${SCRIPT_DIR}/atax-remote-ui.py"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"

mkdir -p "${BIN_DIR}" "${DESKTOP_DIR}"
chmod +x "${UI_SCRIPT}"

ln -sf "${UI_SCRIPT}" "${BIN_DIR}/atax-remote-ui"

cat > "${DESKTOP_DIR}/atax-remote.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=ATAX Remote
Comment=ATAX Remote Worker Control & 30-Day Message Board
Exec=python3 ${UI_SCRIPT}
Terminal=false
Categories=Development;Utility;Network;
StartupNotify=true
EOF

chmod +x "${DESKTOP_DIR}/atax-remote.desktop"
echo "Installed ATAX Remote Linux UI launcher:"
echo "  CLI:     ${BIN_DIR}/atax-remote-ui"
echo "  Desktop: ${DESKTOP_DIR}/atax-remote.desktop"
