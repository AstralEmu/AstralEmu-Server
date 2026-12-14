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

# TEMPORARY LOCAL PATCHES of the Retro Library plugin (decky-rom-library 1.5.x), re-applied
# after every plugin reinstall; remove each one once upstream fixes it:
#  1. The plugin reaches its page only through an entry it adds to Steam's main menu and on
#     current Steam builds it logs "Could not find menu items to patch": add an "Open Retro
#     Library" button to its Decky panel (same route).
#  2. It wraps the game path in single quotes without escaping, so a name such as
#     "Luigi's Mansion 2 HD.nsp" breaks the shell command Steam runs: escape the quotes.
# Idempotent (markers), keeps index.js.orig, fails loudly when the plugin layout changed.
plugin_js="${home}/homebrew/plugins/decky-rom-library/dist/index.js"
if [[ -f "${plugin_js}" ]]; then
    python3 - "${plugin_js}" <<'PY'
import shutil
import sys

path = sys.argv[1]
with open(path, encoding="utf-8") as handle:
    text = handle.read()

patches = [
    (
        "Open Retro Library",
        'window.SP_REACT.createElement(deckyFrontendLib.PanelSection, { title: "Settings" },',
        'window.SP_REACT.createElement(deckyFrontendLib.PanelSection, { title: "Library" }, '
        "window.SP_REACT.createElement(deckyFrontendLib.PanelSectionRow, null, "
        "window.SP_REACT.createElement(deckyFrontendLib.ButtonItem, { layout: \"below\", "
        "onClick: () => { deckyFrontendLib.Router.CloseSideMenus(); "
        'deckyFrontendLib.Router.Navigate("/emudeck-rom-library"); } }, "Open Retro Library"))),'
        'window.SP_REACT.createElement(deckyFrontendLib.PanelSection, { title: "Settings" },',
    ),
    (
        "String(game).replace(",
        "launcher.replace(/{file.path}/g, `'${game}'`)",
        "launcher.replace(/{file.path}/g, `'${String(game).replace(/'/g, \"'\\\\''\")}'`)",
    ),
]
changed = False
for marker, anchor, replacement in patches:
    if marker in text:
        continue
    if anchor not in text:
        sys.exit("Retro Library plugin layout changed, patch not applied: " + marker)
    text = text.replace(anchor, replacement, 1)
    changed = True
if changed:
    shutil.copyfile(path, path + ".orig")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
PY
fi

python3 "${backend}/api.py" rl_init
