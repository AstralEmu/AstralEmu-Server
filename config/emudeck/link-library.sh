#!/usr/bin/env bash
# Bridges the RomM library into EmuDeck's layout without copying anything.
# RomM stores one folder per platform slug under its roms directory; EmuDeck's
# Steam ROM Manager parsers scan its own system directory names. This script
# mounts nothing itself: it links <roms>/<emudeck-system> to <RomM>/<slug>, so
# the same files serve both tools. Unknown-but-present slugs are linked under
# their own name; the directories RomM does not emulate (win, steam, linux) are
# skipped. Idempotent: re-running only refreshes links it owns.
set -euo pipefail

romm_roms="${ROMM_ROMS_DIR:-/home/steamheadless/Emulation/romm}"
emudeck_roms="${HOME:?HOME is not set}/Emulation/roms"

[[ -d "${romm_roms}" ]] || { echo "RomM roms directory ${romm_roms} is missing" >&2; exit 1; }
mkdir -p "${emudeck_roms}"

# RomM platform slug -> EmuDeck system directory (only where they differ).
declare -A alias=(
    [3ds]=n3ds
    [ngc]=gc
    [switch-2]=switch2
)

skip=" win steam linux "
for path in "${romm_roms}"/*; do
    [[ -d "${path}" ]] || continue
    slug="$(basename "${path}")"
    [[ "${skip}" == *" ${slug} "* ]] && continue
    target="${alias[${slug}]:-${slug}}"
    link="${emudeck_roms}/${target}"
    if [[ -L "${link}" ]]; then
        ln -sfn "${path}" "${link}"
    elif [[ -e "${link}" ]]; then
        # A real directory of that name is EmuDeck's own; never replace user data.
        if [[ -n "$(ls -A "${link}" 2>/dev/null)" ]]; then
            echo "kept ${link}: real directory with content" >&2
        else
            rmdir "${link}" && ln -s "${path}" "${link}"
        fi
    else
        ln -s "${path}" "${link}"
    fi
done
