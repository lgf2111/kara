#!/usr/bin/env bash
# One command for a first run and every run after: install what is missing,
# then start the bridge. Later runs skip straight to the bridge.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v uv >/dev/null 2>&1; then
  echo "The duet helper needs uv to install Python. Install it with:"
  echo "  brew install uv"
  echo "or see https://docs.astral.sh/uv/ , then run ./start.sh again."
  exit 1
fi

export PATH="$PWD/.venv/bin:$PATH"
if [ ! -x .venv/bin/python ]; then
  echo "First run: installing the helper (a few minutes, about 1 GB)..."
  uv venv --quiet .venv --python 3.12
  uv pip install --quiet --python .venv/bin/python -r requirements.txt
fi
if [ ! -d .vendor/unmixx/.git ] || [ ! -d .cache/ecapa ]; then
  ./setup.sh
fi

exec python bridge.py "$@"
