"""Tests for astralemu-gamescope: the launcher runs without its forced pointer grab.

Gamescope nested in KWin with --force-grab-cursor keeps its pointer locked and
drops every absolute position, so a browser client in "follow" mode could never
move the pointer. The wrapper filters that one flag out of the image's own
launcher and falls back to the untouched launcher when it cannot do so cleanly.
"""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WRAPPER = ROOT / "docker/steam/rootfs/usr/local/bin/astralemu-gamescope"
FLAG = "--force-grab-cursor"


def run(tmp_path: Path, launcher: str, *args: str) -> subprocess.CompletedProcess[str]:
    path = tmp_path / "launcher"
    path.write_text("#!/usr/bin/env bash\n" + launcher, encoding="utf-8")
    path.chmod(0o755)
    return subprocess.run(
        [str(WRAPPER), *args],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "ASTRALEMU_GAMESCOPE_LAUNCHER": str(path)},
    )


def test_the_forced_grab_is_dropped_and_the_rest_kept(tmp_path: Path) -> None:
    done = run(
        tmp_path,
        "printf '%s\\n' \\\n    --fullscreen \\\n    " + FLAG + " \\\n    --steam\n",
    )
    assert done.stdout.split() == ["--fullscreen", "--steam"]
    assert done.stderr == ""
    assert done.returncode == 0


def test_the_arguments_reach_the_launcher(tmp_path: Path) -> None:
    done = run(tmp_path, 'printf "%s\\n" "$@"\n', "one", "two words")
    assert done.stdout.splitlines() == ["one", "two words"]


def test_a_flag_that_cannot_be_removed_runs_the_launcher_as_is(tmp_path: Path) -> None:
    done = run(tmp_path, "printf '%s\\n' a " + FLAG + " b\n")
    assert done.stdout.split() == ["a", FLAG, "b"]
    assert "still in the launcher" in done.stderr


def test_a_filtered_launcher_that_does_not_parse_runs_as_is(tmp_path: Path) -> None:
    done = run(tmp_path, "echo start\nif true; then\n    " + FLAG + "\nfi\n")
    assert done.stdout.split() == ["start"]
    assert "does not parse" in done.stderr
    assert done.returncode != 0
