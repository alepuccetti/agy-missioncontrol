#!/usr/bin/env bash
set -euo pipefail

export PATH="${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${PATH}"

if command -v agymissioncontrol >/dev/null 2>&1; then
  exec agymissioncontrol mcp "$@"
fi

VENV_BIN="${HOME}/.virtualenvs/agymissioncontrol/bin/agymissioncontrol"
if [[ -x "${VENV_BIN}" ]]; then
  exec "${VENV_BIN}" mcp "$@"
fi

echo "Error: 'agymissioncontrol' executable not found on PATH or in ${VENV_BIN}. Run 'task dev:link' from the repository root." >&2
exit 1
