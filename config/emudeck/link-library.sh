#!/usr/bin/env bash
# Bridges the RomM library into EmuDeck's layout without copying anything.
# RomM stores one folder per platform slug under its roms directory; EmuDeck
# and Retro Library read their own system directory names. This script overlays
# <RomM>/<slug> (read-only) on <roms>/<emudeck-system>, so the same files serve
# both tools. Slugs RomM has but EmuDeck names differently are mapped below;
# other slugs keep their name; the directories RomM does not emulate (win,
# steam, linux) are skipped. Needs root (mount): the unit runs it with a +
# prefix. Idempotent: an existing mount is left alone.
set -euo pipefail

romm_roms="${ROMM_ROMS_DIR:-/home/steamheadless/Emulation/romm}"
emudeck_roms="${HOME:?HOME is not set}/Emulation/roms"

[[ -d "${romm_roms}" ]] || { echo "RomM roms directory ${romm_roms} is missing" >&2; exit 1; }
overlay_root="${HOME}/Emulation/.overlay"
owner="$(stat -c '%u:%g' "${HOME}")"
mkdir -p "${emudeck_roms}" "${overlay_root}"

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
    dir="${emudeck_roms}/${target}"
    upper="${overlay_root}/${target}"
    # Retro Library skips symbolic links and writes EmuDeck's metadata.txt and
    # systeminfo.txt next to the games. An overlay gives it real files to read
    # and a private folder to write in: RomM's library stays read-only and is the
    # only copy of the games. A link made by an earlier version is replaced.
    if [[ -L "${dir}" ]]; then
        rm "${dir}"
    fi
    mkdir -p "${dir}" "${upper}/upper" "${upper}/work"
    find "${dir}" -maxdepth 1 -type l -lname "${romm_roms}/*" -delete
    chown "${owner}" "${upper}/upper"
    if ! mountpoint -q "${dir}"; then
        mount -t overlay overlay \
            -o "lowerdir=${path},upperdir=${upper}/upper,workdir=${upper}/work" "${dir}"
    fi
done
