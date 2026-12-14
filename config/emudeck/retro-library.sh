#!/bin/bash
# Makes EmuDeck's Retro Library plugin work on this headless install.
# The plugin (decky-rom-library) runs "python3 ~/.config/EmuDeck/backend/api.py"
# but the backend provision.sh installs is the bash one, which has no api.py: the
# Python backend only exists on EmuDeck's dev branch, in its python/ folder, and
# still reads the bash backend's settings.sh in "hybrid" mode. This script keeps
# a clone of that branch next to the backend and puts a small api.py in front of
# it that turns hybrid mode on, then builds the game list once the ROM folders
# are in place. Idempotent; run after romm-library-link.
set -euo pipefail

home="${HOME:?HOME is not set}"
folder="${home}/.config/EmuDeck"
backend="${folder}/backend"
python_backend="${folder}/backend-python"
url="${EMUDECK_BACKEND_URL:-https://github.com/dragoonDorise/EmuDeck.git}"
branch="${EMUDECK_PYTHON_BRANCH:-dev}"

[[ -d "${backend}" ]] || { echo "${backend} missing: EmuDeck is not provisioned yet" >&2; exit 1; }

if [[ -d "${python_backend}/.git" ]]; then
    git -C "${python_backend}" pull --quiet --ff-only
else
    git clone --quiet --depth=1 --branch "${branch}" "${url}" "${python_backend}"
fi

cat >"${backend}/api.py" <<'PY'
# Entry point the Retro Library plugin calls; see provision notes in retro-library.sh.
import os
import runpy
import sys
from pathlib import Path

os.environ["EMUDECK_HYBRID"] = "1"
api = Path.home() / ".config" / "EmuDeck" / "backend-python" / "python" / "api.py"
sys.path.insert(0, str(api.parent))
sys.argv[0] = str(api)
runpy.run_path(str(api), run_name="__main__")
PY

python3 "${backend}/api.py" rl_init
