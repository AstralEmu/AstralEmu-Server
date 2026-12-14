#!/bin/bash
# Makes Moonlight's two applications choose the session, so "Desktop" opens
# only the Plasma desktop and "Steam Big Picture" opens only the gamescope Big
# Picture session, never Big Picture as a window inside Plasma.
# steam-headless-session-switch@<mode>.service is the image's own switch: it
# blocks until the session and Steam are ready and returns at once when that
# session is already running, so Sunshine can run it as its prep command.
# Other Sunshine applications in apps.json are kept; the two below are rewritten.
set -euo pipefail

home="${HOME:?HOME is not set}"
directory="${home}/.config/sunshine"
file="${directory}/apps.json"
desktop_app="${SUNSHINE_DESKTOP_APP:-Desktop}"
gaming_app="${SUNSHINE_GAMING_APP:-Steam Big Picture}"

install -d -m 0700 "${directory}"
[[ -s "${file}" ]] || jq -n '{env: {PATH: "$(PATH):$(HOME)/.local/bin"}, apps: []}' >"${file}"

tmp="$(mktemp)"
trap 'rm -f "${tmp}"' EXIT
jq --arg desktop "${desktop_app}" --arg gaming "${gaming_app}" '
    def app($name; $image; $mode): {
        name: $name,
        "image-path": $image,
        "prep-cmd": [{do: "systemctl start steam-headless-session-switch@\($mode).service", undo: ""}]
    };
    .apps = ([app($desktop; "desktop.png"; "desktop"), app($gaming; "steam.png"; "gaming")]
        + [.apps[]? | select(.name != $desktop and .name != $gaming)])
' "${file}" >"${tmp}"
cat "${tmp}" >"${file}"
