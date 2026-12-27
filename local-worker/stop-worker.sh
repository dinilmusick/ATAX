#!/usr/bin/env bash
# Gracefully stops the ATAX Local Compute Worker daemon after finishing any active tasks.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/worker-ctl.sh" stop "$@"
