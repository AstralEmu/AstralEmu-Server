"""Tests for the flatpak shim inside native-emulators.

EmuDeck runs its configuration steps as "flatpak run --command=sh <app> -c <script>".
The shim used to drop the option and hand the script to the emulator binary,
which opened a dialog over the streamed session instead of running it.
"""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "docker/steam/rootfs/usr/local/bin/native-emulators"
DOLPHIN = "org.DolphinEmu.dolphin-emu"


def shim(tmp_path: Path) -> Path:
    text = SCRIPT.read_text(encoding="utf-8")
    start = text.index("<<'SHIM'") + len("<<'SHIM'") + 1
    end = text.index("\nSHIM\n", start)
    path = tmp_path / "flatpak"
    path.write_text(text[start : end + 1], encoding="utf-8")
    path.chmod(path.stat().st_mode | 0o111)
    return path


def run(tmp_path: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(shim(tmp_path)), *args],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "HOME": str(tmp_path)},
    )


def test_command_option_runs_the_command(tmp_path: Path) -> None:
    done = run(tmp_path, "run", "--command=sh", DOLPHIN, "-c", "echo RAN")
    assert done.stdout.strip() == "RAN"
    assert done.returncode == 0


def test_command_option_as_separate_words(tmp_path: Path) -> None:
    done = run(tmp_path, "run", "--command", "sh", DOLPHIN, "-c", "echo RAN")
    assert done.stdout.strip() == "RAN"
