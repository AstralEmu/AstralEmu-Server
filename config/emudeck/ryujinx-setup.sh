#!/usr/bin/env bash
# Gives Ryujinx what it needs to boot a Switch game: the console keys and the firmware,
# both taken from the BIOS folder (RomM library/bios) the owner fills. Idempotent, nothing
# is downloaded. A newer firmware zip replaces the installed one.
set -euo pipefail

home="${HOME:?}"
bios="${EMUDECK_BIOS_DIR:-${home}/Emulation/bios}"
config="${RYUJINX_CONFIG_DIR:-${home}/.config/Ryujinx}"
source_dir="${bios}/ryujinx"

[[ -d "${source_dir}" ]] || exit 0

# Ryujinx has no Wayland backend and the NVIDIA Vulkan driver crashes on the X11 surface of
# Xwayland (vkcube --wsi xcb: segmentation fault), so use its OpenGL renderer on NVIDIA.
if [[ -e /dev/nvidiactl && -f "${config}/Config.json" ]] \
    && [[ "$(jq -r '.graphics_backend' "${config}/Config.json")" != "OpenGl" ]]; then
    jq '.graphics_backend = "OpenGl"' "${config}/Config.json" >"${config}/Config.json.new"
    mv "${config}/Config.json.new" "${config}/Config.json"
fi

mkdir -p "${config}/system"
for name in prod.keys title.keys; do
    found="$(find "${source_dir}" -type f -iname "${name}" -print -quit)"
    [[ -n "${found}" ]] || continue
    cmp -s "${found}" "${config}/system/${name}" || install -m 600 "${found}" "${config}/system/${name}"
done

registered="${config}/bis/system/Contents/registered"
stamp_file="${config}/bis/system/.firmware-source"
firmware="$(find "${source_dir}" -type f -iname 'firmware*.zip' -print | sort -V | tail -n 1)"
[[ -n "${firmware}" ]] || exit 0

stamp="${firmware##*/}:$(stat -c %s "${firmware}")"
installed=""
if [[ -f "${stamp_file}" ]]; then
    installed="$(<"${stamp_file}")"
fi
if [[ "${installed}" == "${stamp}" ]] && [[ -d "${registered}" ]] \
    && [[ -n "$(find "${registered}" -mindepth 1 -print -quit)" ]]; then
    exit 0
fi

# Same layout as Ryujinx's own installer: registered/<nca file name>/00
rm -rf "${registered}"
mkdir -p "${registered}"
python3 - "${firmware}" "${registered}" <<'PY'
import os
import shutil
import sys
import zipfile

archive, target = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(archive) as zf:
    for member in zf.infolist():
        name = os.path.basename(member.filename)
        if member.is_dir() or not name.endswith(".nca"):
            continue
        folder = os.path.join(target, name)
        os.makedirs(folder, exist_ok=True)
        with zf.open(member) as src, open(os.path.join(folder, "00"), "wb") as dst:
            shutil.copyfileobj(src, dst)
PY
printf '%s\n' "${stamp}" >"${stamp_file}"
