#!/usr/bin/env bash
# Launch the Thalika local VoxCPM2 server (local-server/server.py) as its own process.
# It exposes the SAME Gradio /generate endpoint the Next.js app already speaks, so once
# it's up you just point the app at http://localhost:7860 (or click Start in Voice Settings).
#
# Prefers Python 3.10-3.12 and ideally a GPU (MPS on Apple Silicon, CUDA on NVIDIA).
# First run downloads the ~2B model. Runs from anywhere; safe to run under a bare PATH.
set -euo pipefail

# Resolve the repo root regardless of where the script is invoked from.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_DIR="$REPO_ROOT/local-server"
VENV_DIR="$SERVER_DIR/.voxcpm-venv"

cd "$SERVER_DIR"

# The app starts this script with spawn("bash", ...), NOT a login shell, so PATH is whatever the
# Next.js/Electron process inherited. Launched from Finder that is just /usr/bin:/bin:/usr/sbin:/sbin
# and Homebrew's python3.11 is invisible - which made this script exit 1 while the same command
# worked fine in a terminal. Put the usual interpreter locations back on PATH before looking.
for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.pyenv/shims" "$HOME/.local/bin" \
           /Library/Frameworks/Python.framework/Versions/3.12/bin \
           /Library/Frameworks/Python.framework/Versions/3.11/bin; do
  [ -d "$dir" ] && case ":$PATH:" in *":$dir:"*) : ;; *) PATH="$dir:$PATH" ;; esac
done
export PATH

# An existing venv is already the right interpreter - use it and skip discovery entirely, so a
# working install can never be blocked by whatever python happens to be on PATH today.
if [ -x "$VENV_DIR/bin/python" ]; then
  PY_BIN="$VENV_DIR/bin/python"
  echo "[thalika-local] using existing venv ($("$PY_BIN" -c 'import sys;print("%d.%d"%sys.version_info[:2])'))"
else
  # Prefer an explicit 3.11/3.12/3.10; voxcpm/torch wheels are thin on 3.13+.
  PY_BIN=""
  for candidate in python3.11 python3.12 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PY_BIN="$candidate"
      break
    fi
  done
  if [ -z "$PY_BIN" ]; then
    echo "[thalika-local] ERROR: no python3 found on PATH ($PATH)." >&2
    echo "[thalika-local] Install Python 3.11: brew install python@3.11" >&2
    exit 1
  fi
  PY_VERSION="$("$PY_BIN" -c 'import sys;print("%d.%d"%sys.version_info[:2])')"
  echo "[thalika-local] using $PY_BIN ($PY_VERSION)"
  case "$PY_VERSION" in
    3.1[0-2]) : ;;
    *)
      # Not a hard stop any more: voxcpm does import on newer builds, and refusing to try left
      # users with a dead Start button. Warn, attempt it, and let pip fail loudly if wheels are missing.
      echo "[thalika-local] WARNING: Python $PY_VERSION is outside the tested 3.10-3.12 range." >&2
      echo "[thalika-local] Trying anyway. If pip cannot find torch/voxcpm wheels, install 3.11:" >&2
      echo "[thalika-local]   brew install python@3.11   (then delete $VENV_DIR and start again)" >&2
      ;;
  esac
  echo "[thalika-local] creating virtualenv at $VENV_DIR ..."
  "$PY_BIN" -m venv "$VENV_DIR"
fi
# shellcheck disable=SC1091
source "$VENV_DIR/bin/activate"
REQ_HASH="$(python -c 'import hashlib;print(hashlib.sha256(open("requirements.txt","rb").read()).hexdigest())')"
REQ_STAMP="$VENV_DIR/.thalika-requirements"
if [ ! -f "$REQ_STAMP" ] || [ "$(cat "$REQ_STAMP")" != "$REQ_HASH" ]; then
  python -m pip install -U pip >/dev/null
  echo "[thalika-local] installing requirements (first run downloads torch + voxcpm; be patient)..."
  python -m pip install -r requirements.txt
  printf '%s' "$REQ_HASH" > "$REQ_STAMP"
else
  echo "[thalika-local] requirements unchanged; skipping install."
fi

# --- Download the model BEFORE starting the server, so a stall fails loudly + resumes (instead of
# the server hanging at "loading model 0%" forever). HF Hub stalls a lot from some regions; set
# VOXCPM_USE_MODELSCOPE=1 to pull from the ModelScope mirror instead.
if [ "${VOXCPM_USE_MODELSCOPE:-0}" = "1" ]; then
  echo "[thalika-local] downloading weights from ModelScope (resumable)..."
  python -m pip install -U modelscope >/dev/null
  MODEL_DIR="$SERVER_DIR/pretrained_models/VoxCPM2"
  python -c "from modelscope import snapshot_download; snapshot_download('OpenBMB/VoxCPM2', local_dir='$MODEL_DIR')"
  export VOXCPM_MODEL_DIR="$MODEL_DIR"
else
  # Xet-backed parallel downloads are resumable; the timeout turns a network stall into a
  # retryable error instead of a silent forever-hang.
  export HF_XET_HIGH_PERFORMANCE=1
  export HF_HUB_DOWNLOAD_TIMEOUT="${HF_HUB_DOWNLOAD_TIMEOUT:-30}"
  echo "[thalika-local] downloading weights from Hugging Face (resumable; ~8GB first time)..."
  python -c "from huggingface_hub import snapshot_download; snapshot_download('openbmb/VoxCPM2')"
fi

echo "[thalika-local] starting server on http://${VOXCPM_HOST:-127.0.0.1}:${VOXCPM_PORT:-7860} ..."
exec python server.py
