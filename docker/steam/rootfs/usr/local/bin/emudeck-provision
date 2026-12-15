#!/usr/bin/env bash
# One-shot, idempotent EmuDeck provisioning for the Steam Headless desktop user.
# EmuDeck's GUI has no unattended mode, but the GUI only writes
# ~/.config/EmuDeck/settings.json and runs backend/setup.sh (see EmuDeck
# electron src/renderer/pages/EndPage.jsx and backend setup.sh). This script
# does the same without the GUI. Every value below can be overridden by env.
set -euo pipefail

home="${HOME:?HOME is not set}"
folder="${home}/.config/EmuDeck"
backend="${folder}/backend"
marker="${folder}/.provisioned-v${EMUDECK_PROVISION_VERSION:-2}"
url="${EMUDECK_BACKEND_URL:-https://github.com/dragoonDorise/EmuDeck.git}"
# ryujinx is the key EmuDeck keeps, but its installer now downloads
# Ryubing Canary from git.ryujinx.app (backend functions/EmuScripts/emuDeckRyujinx.sh).
emulators="${EMUDECK_EMULATORS:-ra azahar melonds mgba dolphin duckstation pcsx2 ppsspp ryujinx}"
wait_seconds="${EMUDECK_WAIT_STEAM_SECONDS:-600}"

if [[ -e "${marker}" ]]; then
    exit 0
fi

# flatpak --user needs the user session bus, and EmuDeck configures Steam
# shortcuts, so Steam must have created its tree once.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=${XDG_RUNTIME_DIR}/bus}"
for ((i = 0; i < wait_seconds; i++)); do
    [[ -S "${XDG_RUNTIME_DIR}/bus" && -d "${home}/.steam/steam" ]] && break
    sleep 1
done
[[ -S "${XDG_RUNTIME_DIR}/bus" && -d "${home}/.steam/steam" ]] || {
    echo "user bus or ${home}/.steam/steam missing after ${wait_seconds}s" >&2
    exit 1
}

mkdir -p "${folder}"
if [[ ! -d "${backend}/.git" ]]; then
    git clone --depth=1 "${url}" "${backend}"
fi

# EmuDeck stores the distro ID it runs on; take it from the system, not a constant.
# shellcheck source=/dev/null
system="$(. /etc/os-release && printf '%s' "${ID}")"

settings="$(jq -n --arg system "${system}" --arg home "${home}" '{system: $system, storagePath: $home, installFrontends: {steam: {status: true}}, overwriteConfigEmus: {srm: {status: true}}, installEmus: {}}')"
for emulator in ${emulators}; do
    settings="$(jq --arg e "${emulator}" '.installEmus[$e].status = true | .overwriteConfigEmus[$e].status = true' <<<"${settings}")"
done
umask 077
printf '%s\n' "${settings}" >"${folder}/settings.json"

bash "${backend}/setup.sh"
touch "${marker}"
