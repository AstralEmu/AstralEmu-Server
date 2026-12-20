"""Tests for astralemu-save-end: the auto-save of a session's end.

The script is the port of the RomM fork's end-of-session save (its daemon
ran SAVE_AND_QUIT when the player's heartbeat stopped): Sunshine runs it as
the undo of the gaming application when the session ends, whatever ended
it. A RetroArch core is commanded over its network socket; a standalone
emulator is ended the way Steam stops a game, leaving its own exit save.
The RomM push stays in astralemu-romm-sync's loop, so nothing here talks to
RomM.
"""

import importlib.machinery
import importlib.util
import json
import os
import pathlib
import runpy
import socket
import sys
import threading
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
SCRIPT = BINARIES / "astralemu-save-end"


def load() -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_save_end", str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class PlayFake:
    """The launcher module, staged: the pids of one running game and the
    record of every stop."""

    def __init__(self, tmp_path: Path, pids: list[int]) -> None:
        self.REQUEST = str(tmp_path / "play-request.json")
        self.STATE = str(tmp_path / "state")
        self.pids = pids
        self.stopped: list[int] = []

    def game_pids(self, appid: int) -> list[int]:
        return list(self.pids)

    def stop_running(self, appid: int) -> None:
        self.stopped.append(appid)


class SyncFake:
    """The RomM exchange module, staged: only its folders are read here."""

    def __init__(self, tmp_path: Path) -> None:
        self.home = tmp_path

    def retro_dirs(self) -> dict[str, Path]:
        return {
            "savefile_directory": self.home / "Emulation/saves/retroarch",
            "savestate_directory": self.home / "Emulation/saves/retroarch/states",
            "screenshot_directory": self.home / "Emulation/screenshots",
            "system_directory": self.home / "Emulation/bios",
        }


def record(data: dict[str, Any], save: PlayFake) -> None:
    Path(save.STATE).mkdir(parents=True, exist_ok=True)
    Path(save.REQUEST).write_text(json.dumps(data), encoding="utf-8")


def overlay(path: Path, enabled: str = "true", port: str = "55355") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f'# comment\nnetwork_cmd_enable = "{enabled}"\nnetwork_cmd_port = "{port}"\n',
        encoding="utf-8",
    )
    return path


def write_state(folder: Path, name: str, body: str = "state") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / name
    file.write_text(body, encoding="utf-8")
    return file


def test_retroarch_keys_read_the_overlay(tmp_path: Path) -> None:
    module = load()
    path = overlay(tmp_path / "retroarch-session.cfg")
    assert module.retroarch_keys(path) == (True, 55355)


def test_retroarch_keys_without_the_file(tmp_path: Path) -> None:
    module = load()
    assert module.retroarch_keys(tmp_path / "absent.cfg") == (False, 0)


def test_retroarch_keys_turned_off_or_broken(tmp_path: Path) -> None:
    module = load()
    path = tmp_path / "retroarch-session.cfg"
    path.write_text(
        'network_cmd_enable = "false"\nnetwork_cmd_port = "not-num"\n',
        encoding="utf-8",
    )
    assert module.retroarch_keys(path) == (False, 0)


def test_ra_command_reaches_the_socket() -> None:
    module = load()
    listener = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    listener.bind(("127.0.0.1", 0))
    listener.settimeout(5)
    port = listener.getsockname()[1]
    thread = threading.Thread(target=module.ra_command, args=(port, "SAVE_STATE"))
    thread.start()
    data, _ = listener.recvfrom(4096)
    thread.join(5)
    listener.close()
    assert data == b"SAVE_STATE\n"


def test_snapshot_takes_this_game_only(tmp_path: Path) -> None:
    module = load()
    states = tmp_path / "states"
    write_state(states, "a.snes9x.state")
    write_state(states, "other.state")
    (states / "a.folder").mkdir()
    assert list(module.snapshot(states, "a")) == ["a.snes9x.state"]


def test_snapshot_of_a_missing_folder(tmp_path: Path) -> None:
    module = load()
    assert module.snapshot(tmp_path / "absent", "a") == {}


def test_a_state_that_vanishes_between_the_listing_and_the_stat(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load()
    states = tmp_path / "states"
    write_state(states, "a.snes9x.state")
    gone = states / "a.gone.state"
    gone.write_text("x", encoding="utf-8")
    real_stat = pathlib.Path.stat

    def vanishing(self: Path) -> os.stat_result:
        if self.name == "a.gone.state":
            raise FileNotFoundError(self.name)
        return real_stat(self)

    monkeypatch.setattr(pathlib.Path, "stat", vanishing)
    assert list(module.snapshot(states, "a")) == ["a.snes9x.state"]


def test_fresh_state_takes_the_newest_state_of_the_save(
    tmp_path: Path,
) -> None:
    module = load()
    states = tmp_path / "states"
    old = write_state(states, "a.snes9x.state", "before")
    new = write_state(states, "a.state1", "after")
    file = module.fresh_state(
        {old.name: (1, 6), new.name: (1, 6)},
        {old.name: (1, 6), new.name: (2, 5)},
    )
    assert file == "a.state1"


def test_fresh_state_ignores_the_working_state_and_the_unchanged(
    tmp_path: Path,
) -> None:
    module = load()
    states = tmp_path / "states"
    auto = write_state(states, "a.state.auto", "working")
    same = write_state(states, "a.snes9x.state", "untouched")
    png = write_state(states, "a.png", "shot")
    assert (
        module.fresh_state(
            {auto.name: (1, 1), same.name: (1, 9), png.name: (1, 4)},
            {auto.name: (9, 1), same.name: (1, 9), png.name: (2, 4)},
        )
        is None
    )


def test_fresh_state_sees_a_file_that_appeared(tmp_path: Path) -> None:
    module = load()
    states = tmp_path / "states"
    new = write_state(states, "a.snes9x.state", "after")
    assert module.fresh_state({}, {new.name: (5, 5)}) == "a.snes9x.state"


def test_the_mirror_keeps_the_replaced_copy(tmp_path: Path) -> None:
    module = load()
    states = tmp_path / "states"
    source = write_state(states, "a.snes9x.state", "fresh")
    target = states / "a.mgba.state.auto"
    target.write_text("old", encoding="utf-8")
    name = module.mirror(source, target)
    assert name == "a.mgba.state.auto"
    assert target.read_text() == "fresh"
    backups = list((states / ".astralemu-romm-backup").iterdir())
    assert len(backups) == 1
    assert backups[0].read_text() == "old"


def test_the_mirror_without_an_older_copy(tmp_path: Path) -> None:
    module = load()
    states = tmp_path / "states"
    source = write_state(states, "a.snes9x.state", "fresh")
    target = states / "a.mgba.state.auto"
    module.mirror(source, target)
    assert target.read_text() == "fresh"
    assert not (states / ".astralemu-romm-backup").exists()


def end_to_end(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    pids: list[int],
) -> tuple[Any, Any, Any]:
    module: Any = load()
    play, sync = PlayFake(tmp_path, pids=pids), SyncFake(tmp_path)
    monkeypatch.setattr(module, "play_module", lambda: play)
    monkeypatch.setattr(module, "sync_module", lambda: sync)
    return module, play, sync


def test_end_retroarch_speaks_the_fork_sequence(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, sync = end_to_end(tmp_path, monkeypatch, pids=[4321])
    states = sync.retro_dirs()["savestate_directory"]
    overlay(Path(save.STATE) / "retroarch-session.cfg")
    record(
        {
            "appid": 9,
            "path": "/roms/a.sfc",
            "emulator": "snes9x",
            "retroarch": True,
        },
        save,
    )
    spoken: list[tuple[int, str]] = []
    monkeypatch.setattr(
        module, "ra_command", lambda port, word: spoken.append((port, word))
    )
    monkeypatch.setattr(module.time, "sleep", lambda seconds: None)

    def stop_writes_the_state(appid: int) -> None:
        save.stopped.append(appid)
        write_state(states, "a.snes9x.state", "fresh")

    monkeypatch.setattr(save, "stop_running", stop_writes_the_state)
    assert module.run() == 0
    assert spoken == [(55355, "SCREENSHOT"), (55355, "SAVE_STATE")]
    assert save.stopped == [9]
    assert (states / "a.snes9x.state.auto").read_text() == "fresh"


def test_end_retroarch_without_the_overlay_stops_the_game(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[4321])
    record(
        {"appid": 9, "path": "/roms/a.sfc", "emulator": "snes9x", "retroarch": True},
        save,
    )
    spoken: list[Any] = []
    monkeypatch.setattr(module, "ra_command", lambda port, word: spoken.append(word))
    monkeypatch.setattr(module.time, "sleep", lambda seconds: None)
    assert module.run() == 0
    assert spoken == []
    assert save.stopped == [9]


def test_end_retroarch_when_the_core_wrote_no_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[4321])
    overlay(Path(save.STATE) / "retroarch-session.cfg")
    record(
        {"appid": 9, "path": "/roms/a.sfc", "emulator": "snes9x", "retroarch": True},
        save,
    )
    monkeypatch.setattr(module, "ra_command", lambda port, word: None)
    monkeypatch.setattr(module.time, "sleep", lambda seconds: None)
    assert module.run() == 0
    assert save.stopped == [9]
    states = _sync.retro_dirs()["savestate_directory"]
    assert not (states / "a.snes9x.state.auto").exists()


def test_a_standalone_session_ends_the_game(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[4321])
    record({"appid": 9, "path": "/roms/a.3ds", "retroarch": False}, save)
    assert module.run() == 0
    assert save.stopped == [9]


def test_a_session_with_no_game_running_is_ignored(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[])
    record({"appid": 9, "path": "/roms/a.sfc"}, save)
    assert module.run() == 0
    assert save.stopped == []


def test_a_broken_record_ends_nothing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[1])
    Path(save.STATE).mkdir(parents=True)
    Path(save.REQUEST).write_text("{broken", encoding="utf-8")
    assert module.run() == 0
    assert save.stopped == []
    Path(save.REQUEST).write_text("[1]", encoding="utf-8")
    assert module.run() == 0
    assert save.stopped == []


def test_a_failing_save_is_reported_and_ignored(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[1])
    record({"appid": 9, "path": "/roms/a.3ds", "retroarch": False}, save)

    def fail() -> int:
        raise RuntimeError("dead")

    monkeypatch.setattr(module, "run", fail)
    assert module.main([]) == 0
    captured = capsys.readouterr()
    assert "dead" in captured.err


def test_a_failing_run_through_the_command_is_ignored(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module, save, _sync = end_to_end(tmp_path, monkeypatch, pids=[1])
    record({"appid": 9, "path": "/roms/a.3ds", "retroarch": False}, save)
    monkeypatch.setattr(save, "stop_running", lambda appid: 1 / 0)
    assert module.main([]) == 0


def test_the_command_takes_no_options(tmp_path: Path) -> None:
    module = load()
    assert module.main(["--bogus"]) == 2


def test_the_real_loader_caches_its_modules(tmp_path: Path) -> None:
    module = load()
    play = module.play_module()
    assert play.REQUEST == str(module.play_module().REQUEST)
    sync = module.sync_module()
    assert sync.SYNC_INTERVAL == 300
    assert sync.SYNC_INTERVAL == module.sync_module().SYNC_INTERVAL


def test_the_script_runs_and_leaves_nothing_behind(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "argv", [str(SCRIPT)])
    with pytest.raises(SystemExit) as caught:
        runpy.run_path(str(SCRIPT), run_name="__main__")
    assert caught.value.code == 0
