#!/usr/bin/env bash
# Runs before Steam starts (and after it stops, when Steam has just written its config).
# Steam applies Proton to shortcuts that carry no compatibility setting of their own, so the
# Retro Library shortcuts (shell scripts starting native emulators) fail under Proton. An
# explicit mapping with an empty tool name makes Steam run them natively. The plugin reuses
# a small pool of shortcuts, so this covers every shortcut it creates once Steam restarts.
set -euo pipefail

home="${HOME:?}"
steam_root="${STEAM_ROOT:-${home}/.local/share/Steam}"
pattern="${RETRO_SHORTCUT_PATTERN:-Retro Library$|^QuickLaunchEmuDeck$}"
config="${steam_root}/config/config.vdf"

[[ -f "${config}" ]] || exit 0
pgrep -u "$(id -u)" -x steam >/dev/null && { echo "Steam is running: its config would be overwritten" >&2; exit 0; }

python3 - "${steam_root}" "${config}" "${pattern}" <<'PY'
import glob
import re
import struct
import sys

steam_root, config, pattern = sys.argv[1:4]
wanted = set()
for path in glob.glob(steam_root + "/userdata/*/config/shortcuts.vdf"):
    with open(path, "rb") as handle:
        data = handle.read()
    for entry in re.split(rb"\x00\x02appid\x00", data)[1:]:
        appid = struct.unpack("<I", entry[:4])[0]
        name = re.search(rb"\x01[Aa]pp[Nn]ame\x00([^\x00]*)\x00", entry)
        if name and re.search(pattern, name.group(1).decode("utf-8", "replace")):
            wanted.add(appid)

if not wanted:
    sys.exit(0)

with open(config, encoding="utf-8") as handle:
    text = handle.read()
match = re.search(r'("CompatToolMapping"\s*\{)(.*?)(\n\t*\})', text, re.S)
if not match:
    sys.exit("CompatToolMapping section not found in " + config)
body = match.group(2)
indent = re.match(r"\s*", match.group(3)).group(0).lstrip("\n") + "\t"
added = ""
for appid in sorted(wanted):
    if '"%d"' % appid in body:
        continue
    added += ('\n%s"%d"\n%s{\n%s\t"name"\t\t""\n%s\t"config"\t\t""\n%s\t"priority"\t\t"250"\n%s}'
              % (indent, appid, indent, indent, indent, indent, indent))
if added:
    text = text[:match.end(2)] + added + text[match.end(2):]
    with open(config, "w", encoding="utf-8") as handle:
        handle.write(text)
    print("native compatibility mapping added for %d shortcut(s)" % added.count('"name"'))
PY
