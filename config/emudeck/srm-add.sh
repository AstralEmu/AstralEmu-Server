#!/bin/bash
# Adds the RomM library to Steam through Steam ROM Manager's standalone CLI.
# Idempotent and safe to run at every boot: without a logged-in Steam user there
# is no userdata directory to write into, so it exits 0 and tries again at the
# next run. The EmuDeck parsers resolve ${romsdirglobal} and ${steamdirglobal}
# from userSettings.json, which EmuDeck leaves empty on a fresh home: fill them.
set -euo pipefail

home="${HOME:?HOME is not set}"
steam="${home}/.steam/steam"
roms="${home}/Emulation/roms"
settings="${home}/.config/steam-rom-manager/userData/userSettings.json"
cli_dir="${home}/Emulation/tools/srm-cli"
repo="${SRM_CLI_REPO:-SteamGridDB/steam-rom-manager}"

if ! compgen -G "${home}/.local/share/Steam/userdata/*/config" >/dev/null; then
    echo "no logged-in Steam user yet: nothing to add"
    exit 0
fi
[[ -f "${settings}" ]] || { echo "${settings} missing: EmuDeck is not provisioned yet" >&2; exit 1; }

tmp="$(mktemp)"
trap 'rm -f "${tmp}"' EXIT
jq --arg s "${steam}" --arg r "${roms}" \
    '.environmentVariables.steamDirectory = $s | .environmentVariables.romsDirectory = $r' \
    "${settings}" >"${tmp}"
cat "${tmp}" >"${settings}"

if [[ ! -x "${cli_dir}/srm" ]]; then
    arch="$(uname -m)"
    case "${arch}" in
        x86_64) arch=x64 ;;
        aarch64) arch=arm64 ;;
        *) echo "unsupported architecture ${arch}" >&2; exit 1 ;;
    esac
    mkdir -p "${cli_dir}"
    url="$(curl -fsSL "https://api.github.com/repos/${repo}/releases/latest" |
        jq -r --arg a "linux-${arch}.tar.gz" '.assets[] | select(.name | startswith("srm-cli") and endswith($a)) | .browser_download_url' |
        head -n 1)"
    [[ -n "${url}" ]] || { echo "no srm-cli asset found for ${arch}" >&2; exit 1; }
    curl -fsSL "${url}" | tar xz -C "${cli_dir}"
    chmod +x "${cli_dir}/srm"
fi

"${cli_dir}/srm" add
