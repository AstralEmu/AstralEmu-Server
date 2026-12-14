#!/usr/bin/env bash
# Bridges the RomM library into EmuDeck's layout without copying anything.
# RomM stores one folder per platform slug under its roms directory; EmuDeck
# and Retro Library read their own system directory names. This script overlays
# <RomM>/<slug> (read-only) on <roms>/<emudeck-system>, so the same files serve
# both tools. Slugs RomM has but EmuDeck names differently are mapped below;
# other slugs keep their name; the directories RomM does not emulate (win,
# steam, linux) are skipped. Needs root (mount): the unit runs it with a +
# prefix. Idempotent and re-runnable (the timer calls it), see the two helpers.
set -euo pipefail

romm_roms="${ROMM_ROMS_DIR:-/home/steamheadless/Emulation/romm}"
emudeck_roms="${HOME:?HOME is not set}/Emulation/roms"

[[ -d "${romm_roms}" ]] || { echo "RomM roms directory ${romm_roms} is missing" >&2; exit 1; }
overlay_root="${HOME}/Emulation/.overlay"
owner="$(stat -c '%u:%g' "${HOME}")"
mkdir -p "${emudeck_roms}" "${overlay_root}"

# Retro Library lists every file it walks into, so a game folder's update/ or
# dlc/ subfolder appears as an extra game: the plugin strips the [id] tags and
# the cleaned name collides with the base game. Hide those two names in this
# view only, with overlayfs whiteouts (empty character devices 0:0), so RomM
# keeps serving them untouched. Recomputed on every run: a new game or console
# needs no action, and a folder that lost its update/ or dlc/ loses its whiteout.
hide_addons() {
    local source="$1" upper="$2" game name addon whiteout
    for game in "${source}"/*/; do
        [[ -d "${game}" ]] || continue
        name="$(basename "${game}")"
        for addon in update dlc; do
            whiteout="${upper}/${name}/${addon}"
            if [[ -d "${game}${addon}" ]]; then
                mkdir -p "${upper}/${name}"
                if [[ ! -e "${whiteout}" ]]; then
                    mknod "${whiteout}" c 0 0
                elif [[ ! -c "${whiteout}" ]]; then
                    echo "${whiteout} exists and is not a whiteout: left alone" >&2
                fi
            elif [[ -c "${whiteout}" ]]; then
                rm -f "${whiteout}"
            fi
        done
    done
}

# The overlay only picks up a change of its upper directory when it is mounted,
# so a whiteout added or removed needs a fresh mount. Nothing is remounted while
# an emulator runs on these files: the next run of the timer does it.
mount_view() {
    mount -t overlay overlay \
        -o "lowerdir=${1},upperdir=${2}/upper,workdir=${2}/work" "${3}"
}

need_remount() {
    local upper="$1" dir="$2"
    mountpoint -q "${dir}" || return 0
    ! diff -r --no-dereference <(find "${upper}/upper" -name update -o -name dlc 2>/dev/null | sort) \
        <(find "${upper}/upper" -name update -o -name dlc -type c 2>/dev/null | sort) >/dev/null
}

remount_view() {
    local lower="$1" upper="$2" dir="$3" users
    if mountpoint -q "${dir}"; then
        need_remount "${upper}" "${dir}" || return 0
        # pgrep exits 1 when no process matches, which is the normal case here.
        if users="$(pgrep -f -- "${dir}/")"; then
            if grep -qvx -e "$$" -e "${PPID}" <<<"${users}"; then
                echo "an emulator is running: ${dir} is left mounted until the next run" >&2
                return 0
            fi
        fi
        # An earlier run can have stacked two overlays on the same directory, so
        # unmount until the view is gone; a file just closed keeps it busy for a
        # moment, hence the retries.
        for _ in 1 2 3 4 5; do
            mountpoint -q "${dir}" || break
            umount "${dir}" 2>/dev/null
            sleep 1
        done
        if mountpoint -q "${dir}"; then
            echo "${dir} is busy: left mounted until the next run" >&2
            return 0
        fi
    fi
    mount_view "${lower}" "${upper}" "${dir}"
}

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
    hide_addons "${path}" "${upper}/upper"
    remount_view "${path}" "${upper}" "${dir}"
done
