"""Tests for the late init functions of emudeck-provision.

A home provisioned before an emulator joined the list must get that emulator's
init once, without running EmuDeck's whole setup again (which would reset every
other emulator's configuration).
"""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "docker/steam/rootfs/usr/local/bin/emudeck-provision"


def provisioned_home(tmp_path: Path, init_body: str) -> Path:
    """A home whose EmuDeck backend is a stand-in with a recording init."""
    folder = tmp_path / ".config/EmuDeck"
    functions = folder / "backend/functions"
    functions.mkdir(parents=True)
    (folder / "settings.json").write_text("{}", encoding="utf-8")
    (folder / ".provisioned-v2").write_text("", encoding="utf-8")
    (functions / "helperFunctions.sh").write_text("", encoding="utf-8")
    (functions / "jsonToBashVars.sh").write_text(
        'jsonToBashVars() { echo "vars:$1" >>"$HOME/calls"; }\n',
        encoding="utf-8",
    )
    (functions / "all.sh").write_text(
        f'Cemu_init() {{ echo "init:$emudeckFolder" >>"$HOME/calls"; {init_body}; }}\n',
        encoding="utf-8",
    )
    return tmp_path


def provision(home: Path, **env: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(SCRIPT)],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "HOME": str(home), **env},
    )


def test_a_late_init_runs_once_on_a_provisioned_home(tmp_path: Path) -> None:
    home = provisioned_home(tmp_path, "true")
    first = provision(home)
    assert first.returncode == 0, first.stderr
    folder = home / ".config/EmuDeck"
    assert (folder / ".provisioned-Cemu_init-v1").exists()
    calls = (home / "calls").read_text(encoding="utf-8").splitlines()
    assert calls == [f"vars:{folder}/settings.json", f"init:{folder}"]
    assert provision(home).returncode == 0
    assert (home / "calls").read_text(encoding="utf-8").splitlines() == calls


def test_a_failing_late_init_runs_again_next_time(tmp_path: Path) -> None:
    home = provisioned_home(tmp_path, "false")
    done = provision(home)
    assert done.returncode == 0
    assert "Cemu_init failed" in done.stderr
    assert not (home / ".config/EmuDeck/.provisioned-Cemu_init-v1").exists()


def test_the_late_list_can_be_emptied(tmp_path: Path) -> None:
    home = provisioned_home(tmp_path, "true")
    assert provision(home, EMUDECK_LATE_INITS="").returncode == 0
    assert not (home / "calls").exists()


def test_a_home_without_a_backend_is_left_alone(tmp_path: Path) -> None:
    folder = tmp_path / ".config/EmuDeck"
    folder.mkdir(parents=True)
    (folder / ".provisioned-v2").write_text("", encoding="utf-8")
    assert provision(tmp_path).returncode == 0
    assert not (folder / ".provisioned-Cemu_init-v1").exists()
