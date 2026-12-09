#!/usr/bin/env bash
# Starts the ATAX Local Compute Worker daemon.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/worker-ctl.sh" start "$@"
