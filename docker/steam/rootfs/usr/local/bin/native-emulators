#!/usr/bin/env bash
# Install the non-Flatpak builds of the emulators EmuDeck ships as Flatpak,
# plus a flatpak shim that routes only those app ids to them.
#
# Why: flatpak cannot run inside this container. Its bubblewrap helper needs to
# mount a fresh /proc inside a user namespace, which the host refuses here
# ("unshare -U -r -p --mount-proc" -> Operation not permitted; as root it
# works, and flatpak refuses to run as root). Every Flatpak emulator therefore
# died at launch: RetroArch (NES, SNES, N64, PSX cores) and Dolphin (GameCube,
# Wii). The official non-Flatpak builds run fine, so they are downloaded here
# and the shim sends "flatpak run <these ids>" to them. Every other flatpak call
# is forwarded to the real binary untouched: nothing is removed.
#
# Idempotent: an existing install with the same version marker is kept.
set -euo pipefail

user=${EMULATOR_USER:-steamheadless}
home=$(getent passwd "${user}" | cut -d: -f6)
apps="${home}/Applications"
marker_dir="${home}/.local/share/astralemu"
# Pinned on purpose: the RetroArch .7z layout and the Dolphin asset names are
# not part of any stable contract, and an emulator that changes under the
# owner's library is worse than an old one. Both are overridable.
retroarch_version=${RETROARCH_VERSION:-1.22.2}
dolphin_release=${DOLPHIN_RELEASE:-2609b}
retroarch_url="https://buildbot.libretro.com/stable/${retroarch_version}/linux/x86_64/RetroArch.7z"
dolphin_url="https://dl.dolphin-emu.org/releases/${dolphin_release}/dolphin-${dolphin_release}-x64.AppImage"
melonds_version=${MELONDS_VERSION:-1.1}
ppsspp_version=${PPSSPP_VERSION:-2.0}
melonds_url="https://melonds.kuribo64.net/downloads/melonDS-${melonds_version}-appimage-x86_64.zip"
ppsspp_url="https://github.com/hrydgard/ppsspp/releases/download/v${ppsspp_version}/PPSSPP-v${ppsspp_version}-anylinux-x86_64.AppImage"

log() { printf 'native-emulators: %s\n' "$*"; }

as_user() { runuser -u "${user}" -- "$@"; }

install -d -o "${user}" -g "${user}" -m 755 "${apps}" "${marker_dir}"

if [ ! -x "${apps}/RetroArch.AppImage" ] || \
   [ "$(cat "${marker_dir}/retroarch.version" 2>/dev/null)" != "${retroarch_version}" ]; then
    log "installing RetroArch ${retroarch_version}"
    tmp=$(mktemp -d)
    trap 'rm -rf "${tmp}"' EXIT
    curl -fsSL --retry 3 -o "${tmp}/RetroArch.7z" "${retroarch_url}"
    # The archive is the release artifact; refuse to unpack anything 7z cannot
    # verify rather than leave a half installation behind. Upstream packs an
    # AppImage inside it (checked at 1.22.2).
    7z t "${tmp}/RetroArch.7z" >/dev/null
    7z x -y -o"${tmp}/out" "${tmp}/RetroArch.7z" >/dev/null
    appimage=$(find "${tmp}/out" -maxdepth 2 -name '*.AppImage' -type f | head -1)
    if [ -z "${appimage}" ] || ! grep -q ELF < <(head -c 4 "${appimage}"); then
        echo "native-emulators: no AppImage in ${retroarch_url}" >&2
        exit 1
    fi
    install -o "${user}" -g "${user}" -m 755 "${appimage}" "${apps}/RetroArch.AppImage"
    printf '%s\n' "${retroarch_version}" >"${marker_dir}/retroarch.version"
fi

if [ ! -x "${apps}/dolphin.AppImage" ] || \
   [ "$(cat "${marker_dir}/dolphin.version" 2>/dev/null)" != "${dolphin_release}" ]; then
    log "installing Dolphin ${dolphin_release}"
    tmp=$(mktemp -d)
    trap 'rm -rf "${tmp}"' EXIT
    curl -fsSL --retry 3 -o "${tmp}/dolphin.AppImage" "${dolphin_url}"
    if ! grep -q ELF < <(head -c 4 "${tmp}/dolphin.AppImage"); then
        echo "native-emulators: ${dolphin_url} is not an ELF binary" >&2
        exit 1
    fi
    install -o "${user}" -g "${user}" -m 755 "${tmp}/dolphin.AppImage" "${apps}/dolphin.AppImage"
    printf '%s\n' "${dolphin_release}" >"${marker_dir}/dolphin.version"
fi

if [ ! -x "${apps}/melonDS.AppImage" ] || \
   [ "$(cat "${marker_dir}/melonds.version" 2>/dev/null)" != "${melonds_version}" ]; then
    log "installing melonDS ${melonds_version}"
    tmp=$(mktemp -d)
    curl -fsSL --retry 3 -o "${tmp}/melonds.zip" "${melonds_url}"
    python3 - "${tmp}/melonds.zip" "${tmp}" <<'PY'
import sys
import zipfile

archive, dest = sys.argv[1:3]
with zipfile.ZipFile(archive) as zf:
    if zf.testzip() is not None:
        sys.exit("corrupt melonDS archive")
    names = [n for n in zf.namelist() if n.endswith(".AppImage")]
    if len(names) != 1 or "/" in names[0]:
        sys.exit("expected one top-level AppImage, got %r" % names)
    zf.extract(names[0], dest)
    print(names[0])
PY
    appimage=$(find "${tmp}" -maxdepth 1 -name '*.AppImage' -type f | head -1)
    if ! grep -q ELF < <(head -c 4 "${appimage}"); then
        echo "native-emulators: no AppImage in ${melonds_url}" >&2
        exit 1
    fi
    install -o "${user}" -g "${user}" -m 755 "${appimage}" "${apps}/melonDS.AppImage"
    rm -rf "${tmp}"
    printf '%s\n' "${melonds_version}" >"${marker_dir}/melonds.version"
fi

if [ ! -x "${apps}/PPSSPP.AppImage" ] || \
   [ "$(cat "${marker_dir}/ppsspp.version" 2>/dev/null)" != "${ppsspp_version}" ]; then
    log "installing PPSSPP ${ppsspp_version}"
    tmp=$(mktemp -d)
    curl -fsSL --retry 3 -o "${tmp}/ppsspp.AppImage" "${ppsspp_url}"
    if ! grep -q ELF < <(head -c 4 "${tmp}/ppsspp.AppImage"); then
        echo "native-emulators: ${ppsspp_url} is not an ELF binary" >&2
        exit 1
    fi
    install -o "${user}" -g "${user}" -m 755 "${tmp}/ppsspp.AppImage" "${apps}/PPSSPP.AppImage"
    rm -rf "${tmp}"
    printf '%s\n' "${ppsspp_version}" >"${marker_dir}/ppsspp.version"
fi

# The shim. Kept small and literal so anyone reading the emulator launcher sees
# where the call really goes.
shim="${1:-/usr/local/bin/flatpak}"
shim_body=$(cat <<'SHIM'
#!/usr/bin/env bash
# Routes the Flatpak emulators to their native builds (flatpak cannot run in
# this container: see native-emulators.sh). Every other call reaches the real
# flatpak unchanged.
real=/usr/bin/flatpak
[ "$1" = run ] || exec "${real}" "$@"
shift
# flatpak options come before the app id; none of them apply to a native binary.
while [ "$#" -gt 0 ]; do
    case "$1" in
        -*) shift ;;
        *) break ;;
    esac
done
appid=${1:-}
[ "$#" -gt 0 ] && shift
home=${HOME:-/home/steamheadless}
case "${appid}" in
    org.libretro.RetroArch)
        app="${home}/Applications/RetroArch.AppImage"
        if [ -x "${app}" ]; then
            # EmuDeck keeps RetroArch's settings and cores in the Flatpak dir;
            # the native build reads them through that config file.
            cfg="${home}/.var/app/org.libretro.RetroArch/config/retroarch/retroarch.cfg"
            export APPIMAGE_EXTRACT_AND_RUN=1
            if [ -f "${cfg}" ]; then
                exec "${app}" -c "${cfg}" "$@"
            fi
            exec "${app}" "$@"
        fi
        ;;
    net.kuribo64.melonDS)
        if [ -x "${home}/Applications/melonDS.AppImage" ]; then
            APPIMAGE_EXTRACT_AND_RUN=1 exec "${home}/Applications/melonDS.AppImage" "$@"
        fi
        ;;
    org.ppsspp.PPSSPP)
        if [ -x "${home}/Applications/PPSSPP.AppImage" ]; then
            APPIMAGE_EXTRACT_AND_RUN=1 exec "${home}/Applications/PPSSPP.AppImage" "$@"
        fi
        ;;
    org.DolphinEmu.dolphin-emu)
        if [ -x "${home}/Applications/dolphin.AppImage" ]; then
            APPIMAGE_EXTRACT_AND_RUN=1 exec "${home}/Applications/dolphin.AppImage" "$@"
        fi
        ;;
esac
exec "${real}" run "${appid}" "$@"
SHIM
)
printf '%s\n' "${shim_body}" >"${shim}"
chmod 755 "${shim}"
log "shim installed at ${shim}"
