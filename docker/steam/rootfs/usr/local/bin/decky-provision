#!/usr/bin/env bash
# One-shot, idempotent Decky Loader install for the Steam Headless desktop user.
# Uses the official installer (decky-installer install_release.sh), which needs
# root and reads the target user from SUDO_USER. Plugins are plain zip drops
# into <home>/homebrew/plugins (same method EmuDeck's own plugin installer uses).
# Decky injects only into Steam's Big Picture (GamepadUI) tab, and Steam reads
# .cef-enable-remote-debugging at start: restart Steam once after the first run.
set -euo pipefail

user="${DECKY_USER:-steamheadless}"
home="$(getent passwd "${user}" | cut -d: -f6)"
[[ -n "${home}" ]] || { echo "unknown user ${user}" >&2; exit 1; }
marker="${home}/homebrew/.provisioned-v${DECKY_PROVISION_VERSION:-2}"
installer="${DECKY_INSTALLER_URL:-https://github.com/SteamDeckHomebrew/decky-installer/releases/latest/download/install_release.sh}"
# EmuDeck's own official plugins (EmuDeck backend functions/ToolScripts/emuDeckPlugins.sh installs
# the same two zips): EmuDecky and Retro Library (decky-rom-library).
plugins="${DECKY_PLUGIN_URLS:-https://github.com/EmuDeck/EmuDecky/releases/latest/download/EmuDecky.zip https://github.com/EmuDeck/decky-rom-library/releases/latest/download/decky-rom-library.zip}"

# The marker lives in the persistent home, but plugin_loader.service lives in the
# container's /etc, which a container recreation resets: both must be present.
if [[ -e "${marker}" ]] && systemctl cat plugin_loader.service >/dev/null 2>&1; then
    exit 0
fi

# The installer touches ~/.steam/steam/.cef-enable-remote-debugging, so Steam must
# have created its tree once.
for ((i = 0; i < ${DECKY_WAIT_STEAM_SECONDS:-600}; i++)); do
    [[ -d "${home}/.steam/steam" ]] && break
    sleep 1
done
[[ -d "${home}/.steam/steam" ]] || { echo "${home}/.steam/steam missing" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
curl -fsSL "${installer}" -o "${work}/install_release.sh"
SUDO_USER="${user}" bash "${work}/install_release.sh"

install -d -o "${user}" -g "${user}" "${home}/homebrew/plugins"
for url in ${plugins}; do
    curl -fsSL "${url}" -o "${work}/plugin.zip"
    unzip -qo "${work}/plugin.zip" -d "${home}/homebrew/plugins"
done
chown -R "${user}:${user}" "${home}/homebrew/plugins"
systemctl restart plugin_loader.service
touch "${marker}"
