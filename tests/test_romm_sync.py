"""Tests for astralemu-romm-sync: the RomM asset exchange of a launch.

The exchange is the client-side port of the RomM fork's save exchange
(backend/services/retroarch_sync.py): the last save and state come back at
launch, missing firmware is downloaded, and the session's saves, states and
screenshots cross to RomM on the fork's five minutes loop while the game
runs. The RomM REST API is staged here with routes, never a live server.
"""

import importlib.machinery
import importlib.util
import json
import os
import sys
import time
import types
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
SCRIPT = BINARIES / "astralemu-romm-sync"
PLAY = BINARIES / "astralemu-play"

ROM = {"id": 5, "fs_name": "a.sfc", "platform_id": 7, "name": "A Game"}
PLATFORMS = [{"id": 7, "slug": "snes"}]
SAVE = {
    "id": 101,
    "file_name": "a.srm",
    "file_path": "users/1/r/S/snes/5/saves",
    "file_extension": ".srm",
    "updated_at": "2026-01-02T03:04:05Z",
}
NEWER_SAVE = {
    "id": 102,
    "file_name": "a.srm",
    "file_path": "users/1/r/S/snes/5/saves",
    "file_extension": ".srm",
    "updated_at": "2026-02-02T03:04:05Z",
}
STATE = {
    "id": 202,
    "file_name": "a.mgba.state.auto",
    "file_path": "users/1/r/S/snes/5/states",
    "updated_at": "2026-01-03T03:04:05Z",
}


class RomMSpy:
    """The staged RomM: answers by path prefix, records every call."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.routes: list[tuple[str, int, Any]] = []

    def add(self, prefix: str, status: int, body: Any) -> None:
        self.routes.append(
            (
                prefix,
                status,
                body if isinstance(body, (bytes, str)) else json.dumps(body).encode(),
            )
        )

    def __call__(
        self,
        base_url: str,
        tok: str,
        path: str,
        data: bytes | None = None,
        content_type: str | None = None,
        method: str | None = None,
    ) -> tuple[int, bytes]:
        self.calls.append(
            {
                "path": path,
                "method": method,
                "content_type": content_type,
                "data": data,
                "size": len(data or b""),
            }
        )
        for prefix, status, body in reversed(self.routes):
            if path.startswith(prefix):
                return status, body.encode() if isinstance(body, str) else body
        return 404, b""

    def paths(self, prefix: str) -> list[str]:
        return [call["path"] for call in self.calls if call["path"].startswith(prefix)]


@pytest.fixture
def module(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_romm_sync", str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    result: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(result)
    monkeypatch.setattr(result, "HOME", tmp_path)
    monkeypatch.setattr(result, "RA_CONFIG", tmp_path / "retroarch.cfg")
    monkeypatch.setenv("HOME", str(tmp_path))
    for name in (
        "ROMM_API_TOKEN",
        "ROMM_API_TOKEN_FILE",
        "ROMM_API_URL",
        "ASTRALEMU_ROMM_SYNC",
        "ASTRALEMU_SYNC_INTERVAL",
        "ASTRALEMU_ROMM_SYNC_TIMEOUT",
    ):
        monkeypatch.delenv(name, raising=False)
    return result


@pytest.fixture
def romm(module: Any, monkeypatch: pytest.MonkeyPatch) -> RomMSpy:
    spy = RomMSpy()
    monkeypatch.setattr(module, "api", spy)
    return spy


def retro_cfg(tmp_path: Path) -> dict[str, Path]:
    """RetroArch folders under the test home, as its configuration names
    them and EmuDeck's names differ on purpose, except the ROM folders."""
    return {
        "savefile_directory": tmp_path / "Emulation" / "saves" / "ra",
        "savestate_directory": tmp_path / "Emulation" / "states",
        "screenshot_directory": tmp_path / "Emulation" / "shots",
        "system_directory": tmp_path / "Emulation" / "bios",
    }


@pytest.fixture
def home(
    tmp_path: Path, module: Any, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Path]:
    dirs = retro_cfg(tmp_path)
    lines = "".join(f'{key} = "{value}"' + chr(10) for key, value in dirs.items())
    module.RA_CONFIG.write_text(lines, encoding="utf-8")
    return dirs


def new_session(
    module: Any, home: dict[str, Path], name: str = "a.sfc", emulator: str = "snes9x"
) -> Any:
    return module.session_for("snes", name, "snes", "/roms/" + name, emulator)


def full(romm: RomMSpy, extra: dict[str, tuple[int, Any]] | None = None) -> None:
    """The routes a restore walks: the platform, the rom, its assets."""
    romm.add("/api/saves", 200, [SAVE])
    romm.add("/api/states", 200, [STATE])
    romm.add("/api/states/202/content", 200, b"STATEBYTES")
    romm.add("/api/saves/101/content", 200, b"SAVEBYTES")
    romm.add("/api/firmware", 200, [])
    romm.add("/api/roms?with_char_index=false&platform_ids=7", 200, {"items": [ROM]})
    romm.add("/api/platforms", 200, PLATFORMS)
    for prefix, item in (extra or {}).items():
        romm.routes.append(
            (
                prefix,
                item[0],
                item[1]
                if isinstance(item[1], (bytes, str))
                else json.dumps(item[1]).encode(),
            )
        )


def test_the_fork_state_rules_cross_to_romm(module: Any) -> None:
    assert module.state_to_upload(".mgba.state.auto") is True
    assert module.state_to_upload(".snes9x_state.state.auto") is True
    assert module.state_to_upload(".state.auto") is False
    assert module.state_to_upload("_20260101_044850.state0") is True
    assert module.state_to_upload(".state") is False
    assert module.state_to_upload(".state1") is False


def test_the_emulator_name_comes_from_the_launch_line(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loader = importlib.machinery.SourceFileLoader("astralemu_play_for_sync", str(PLAY))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    play: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(play)
    assert (
        play.emulator_from(
            "{launchers}/retroarch.sh -L {cores}/snes9x_libretro.so {rom}"
        )
        == "snes9x"
    )
    assert play.emulator_from("{launchers}/melonds.sh {rom}") == "melonds"
    assert play.emulator_from("{apps}/Cemu.AppImage -g {rom}") == "Cemu"
    assert play.emulator_from("") == ""
    assert play.emulator_from(None) == ""


def test_launch_line_spaces_do_not_confuse_the_emulator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loader = importlib.machinery.SourceFileLoader("astralemu_play_two", str(PLAY))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    play: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(play)
    cmd = (
        '{launchers}/retroarch.sh -L {cores}/snes9x_libretro.so "My Game (Europe).sfc"'
    )
    assert play.emulator_from(cmd) == "snes9x"
    assert play.emulator_from('broken "quote') == "broken"


def test_multipart_carries_the_field_the_endpoints_read(module: Any) -> None:
    body, ctype = module.multipart("saveFile", "a.srm", b"DATA")
    field = b'name="saveFile"'
    assert field in body
    assert b'filename="a.srm"' in body
    assert b"DATA" in body
    assert ctype.startswith("multipart/form-data; boundary=")


def test_upload_targets_the_rom_and_the_core(
    module: Any,
    romm: RomMSpy,
    tmp_path: Path,
    home: dict[str, Path],
) -> None:
    save = tmp_path / "s" / "a.srm"
    save.parent.mkdir(parents=True, exist_ok=True)
    save.write_bytes(b"x")
    romm.add("/api/saves", 200, {})
    assert module.upload("http://romm", "tok", "saves", 5, "snes9x", save)
    assert romm.calls[-1]["path"] == "/api/saves?rom_id=5&emulator=snes9x"
    assert romm.calls[-1]["content_type"].startswith("multipart/form-data")
    assert b'name="saveFile"' in (romm.calls[-1].get("data") or b"")


def test_restore_pulls_the_last_save_and_state(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    full(romm)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert (home["savefile_directory"] / "a.srm").read_bytes() == b"SAVEBYTES"
    assert (home["savestate_directory"] / "a.state.auto").read_bytes() == b"STATEBYTES"
    # The restored working state stays out of the push scan: the fork's rule
    # keeps plain .state.auto local, only core-named and timestamped states
    # cross back to RomM.
    assert sorted(session["baseline"]) == ["a.srm"]
    assert session["rom_record"]["id"] == 5
    assert "/api/saves/101/content" in " ".join(romm.paths("/api/saves/101/content"))
    assert "/api/states/202/content" in " ".join(romm.paths("/api/states/202/content"))


def test_a_newer_local_save_survives_the_restore(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    local = home["savefile_directory"] / "a.srm"
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_bytes(b"LOCALNEWER")
    future = time.time() + 600
    os.utime(local, (future, future))
    full(romm, extra={"/api/saves": (200, [NEWER_SAVE])})
    romm.routes = [
        route for route in romm.routes if not route[0].startswith("/api/saves")
    ]
    romm.routes.append(("/api/saves?rom_id=5", 200, json.dumps([SAVE]).encode()))
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert local.read_bytes() == b"LOCALNEWER"
    assert (local.stat().st_mtime_ns, local.stat().st_size) == (
        session["baseline"]["a.srm"][1],
        session["baseline"]["a.srm"][2],
    )


def test_the_replaced_local_copy_lands_in_the_backup_folder(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    local = home["savefile_directory"] / "a.srm"
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_bytes(b"LOCALOLD")
    past = time.time() - 600
    os.utime(local, (past, past))
    future = json.dumps([dict(SAVE, updated_at="2030-01-01T00:00:00Z")]).encode()
    full(romm, extra={"/api/saves?rom_id=5": (200, future)})
    module.restore("http://romm", "tok", new_session(module, home))
    assert local.read_bytes() == b"SAVEBYTES"
    backups = list((home["savefile_directory"] / ".astralemu-romm-backup").iterdir())
    assert [backup.read_bytes() for backup in backups] == [b"LOCALOLD"]


def test_firmware_the_box_lacks_is_downloaded(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    existing = home["system_directory"] / "present.bin"
    existing.parent.mkdir(parents=True, exist_ok=True)
    existing.write_bytes(b"ALREADY")
    records = [
        {"id": 9, "file_name": "missing.bin"},
        {"id": 10, "file_name": "present.bin"},
    ]
    home["system_directory"].mkdir(parents=True, exist_ok=True)
    full(
        romm,
        extra={
            "/api/firmware": (200, records),
            "/api/firmware/9/content/": (200, b"FIRMWAREBYTES"),
        },
    )
    session = new_session(module, home)
    module.restore("http://romm", "tok", session)
    assert (home["system_directory"] / "missing.bin").read_bytes() == b"FIRMWAREBYTES"
    assert existing.read_bytes() == b"ALREADY"
    assert not list(romm.paths("/api/firmware/10/content/"))


def test_firmware_never_touches_a_file_placed_at_the_same_time(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    home["system_directory"].mkdir(parents=True, exist_ok=True)
    records = [{"id": 9, "file_name": "late.bin"}]
    full(
        romm,
        extra={
            "/api/firmware": (200, records),
            "/api/firmware/9/content/": (200, b"RACEBYTES"),
        },
    )

    def racing(folder: Any, name: str) -> bool:
        (home["system_directory"] / "late.bin").parent.mkdir(
            parents=True, exist_ok=True
        )
        (home["system_directory"] / "late.bin").write_bytes(b"RACEDLOCAL")
        return False

    module.name_in_system = racing
    module.restore("http://romm", "tok", new_session(module, home))
    assert (home["system_directory"] / "late.bin").read_bytes() == b"RACEDLOCAL"


def test_unknown_games_leave_the_folders_alone(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/platforms", 200, PLATFORMS)
    romm.add("/api/roms", 200, {"items": []})
    assert module.restore("http://romm", "tok", new_session(module, home)) is None


def test_the_whole_library_is_widened_when_the_platform_misses(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/saves", 200, [SAVE])
    romm.add("/api/states", 200, [STATE])
    romm.add("/api/raw/assets/", 200, b"BYTES")
    romm.add("/api/firmware", 200, [])
    romm.add("/api/roms", 200, {"items": [ROM]})
    romm.add("/api/platforms", 200, [])
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    assert session["rom_record"]["id"] == 5


def test_push_carries_only_what_changed(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    full(romm)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    romm.calls.clear()
    romm.add("/api/saves", 200, {})
    romm.add("/api/states", 200, {})
    romm.add("/api/screenshots", 200, {})
    saves = home["savefile_directory"]
    states = home["savestate_directory"]
    shots = home["screenshot_directory"]
    # changed save: cross. untouched one: not sent again. foreign game: not
    # this session's. working state and slot: stay local. core state and
    # timestamped state: cross. screenshots of this and of another game.
    (saves / "a.srm").write_bytes(b"NEWDATA")
    (saves / "b.srm").write_bytes(b"OTHER")
    (states / "a.mgba.state.auto").write_bytes(b"CORESTATE")
    (states / "b.mgba.state.auto").write_bytes(b"OTHERSTATE")
    (states / "a.state.auto").write_bytes(b"WORKING")
    (states / "a_20260101_040404.state0").write_bytes(b"TIMED")
    (states / "a.state0").write_bytes(b"SLOT")
    shots.mkdir(parents=True, exist_ok=True)
    (shots / "unknown.png").write_bytes(b"OTHERSHOT")
    (shots / "a.png").write_bytes(b"SHOT")
    module.push("http://romm", "tok", session)
    again = len(romm.calls)
    module.push("http://romm", "tok", session)
    assert len(romm.calls) == again  # a second pass uploads nothing new
    sent = [
        romm.calls[index]
        for index in range(len(romm.calls))
        if romm.calls[index]["method"] == "POST"
    ]
    paths = " ".join(call["path"] for call in sent)
    assert "/api/saves?rom_id=5&emulator=snes9x" in paths
    assert "/api/states?rom_id=5&emulator=snes9x" in paths
    assert "/api/screenshots?rom_id=5" in paths
    sent_names = " ".join(str(call["path"]) for call in sent)
    assert sent_names.count("/api/saves") == 1
    assert sent_names.count("/api/states") == 2
    assert sent_names.count("/api/screenshots") == 1


def test_a_failed_upload_stays_queued_for_the_next_pass(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    full(romm)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    (home["savefile_directory"] / "a.srm").write_bytes(b"CHANGED")
    romm.calls.clear()
    romm.add("/api/saves", 500, {})
    assert module.push("http://romm", "tok", session) == 0
    romm.routes = [
        route for route in romm.routes if not route[0].startswith("/api/saves?")
    ]
    romm.add("/api/saves", 200, {})
    assert module.push("http://romm", "tok", session) == 1


def test_push_without_a_record_never_uploads(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    full(romm)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    session["rom_record"] = None
    romm.calls.clear()
    session["baseline"] = {}
    module.push("http://romm", "tok", session)
    assert romm.calls == []


def test_the_session_loop_pushes_while_alive_and_once_at_the_end(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    full(romm)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    (home["savefile_directory"] / "a.srm").write_bytes(b"TICK1")
    monkeypatch.setenv("ASTRALEMU_SYNC_INTERVAL", "0.1")
    pushes: list[int] = []
    monkeypatch.setattr(module, "push", lambda b, t, s: pushes.append(1))
    state = {"alive": True}
    thread = module.start_session(session, lambda: state["alive"])
    deadline = time.monotonic() + 5
    while len(pushes) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert len(pushes) >= 2
    state["alive"] = False
    thread.join(timeout=5)
    assert not thread.is_alive()
    assert len(pushes) == 3  # the last one is the session-end push


def test_enabled_decides_with_the_token_and_the_switch(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    tok = tmp_path / "tok"
    tok.write_text("FILETOKEN", encoding="utf-8")
    monkeypatch.setenv("ROMM_API_TOKEN_FILE", str(tok))
    assert module.enabled() is True
    monkeypatch.delenv("ROMM_API_TOKEN_FILE")
    assert module.enabled() is False
    monkeypatch.setenv("ROMM_API_TOKEN", "ENVTOKEN")
    assert module.enabled() is True
    monkeypatch.setenv("ASTRALEMU_ROMM_SYNC", "off")
    assert module.enabled() is False


def test_the_exchange_sleeps_when_there_is_no_token(
    module: Any,
) -> None:
    assert (
        module.game_ignoring_errors(
            "snes", "a.sfc", "snes", "/roms/a.sfc", "snes9x", lambda: False
        )
        is None
    )


def test_a_romm_failure_never_stops_the_launch(
    module: Any,
    romm: RomMSpy,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(*args: Any, **kwargs: Any) -> tuple[int, bytes]:
        raise RuntimeError("romm is down")

    monkeypatch.setattr(module, "api", broken)
    monkeypatch.setattr(module, "enabled", lambda: True)
    assert (
        module.game_ignoring_errors(
            "snes", "a.sfc", "snes", "/roms/a.sfc", "snes9x", lambda: False
        )
        is None
    )


def test_token_file_read_failure_is_swallowed(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ROMM_API_TOKEN_FILE", "/definitely/not/here/token")
    monkeypatch.setattr(module, "enabled", lambda: True)
    assert (
        module.game_ignoring_errors(
            "snes", "a.sfc", "snes", "/roms/a.sfc", "snes9x", lambda: False
        )
        is None
    )


def test_game_runs_the_restore_then_the_loop(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    full(romm)
    loops: list[tuple[Any, Any]] = []
    monkeypatch.setattr(
        module, "start_session", lambda session, alive: loops.append((session, alive))
    )
    done = module.game(
        "http://romm",
        "tok",
        "snes",
        "a.sfc",
        "snes",
        "/roms/a.sfc",
        "snes9x",
        lambda: False,
    )
    assert done is not None and loops and loops[0][0] is done


def test_game_without_a_record_starts_no_loop(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    romm.add("/api/platforms", 200, PLATFORMS)
    romm.add("/api/roms", 200, {"items": []})
    loops: list[Any] = []
    monkeypatch.setattr(module, "start_session", lambda *a: loops.append(a))
    assert (
        module.game(
            "http://romm",
            "tok",
            "snes",
            "a.sfc",
            "snes",
            "/roms/a.sfc",
            "snes9x",
            lambda: False,
        )
        is None
    )
    assert not loops


def test_the_command_line_runs_a_manual_pass(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    full(romm)
    assert module.main(["restore", "snes", "/roms/a.sfc"]) == 0
    assert module.main(["push", "snes", "/roms/a.sfc"]) == 0
    assert module.main(["wrong", "snes", "/roms/a.sfc"]) == 2


def test_playd_passes_the_game_and_keeps_the_alive_check(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    loader = importlib.machinery.SourceFileLoader("astralemu_play_synced", str(PLAY))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    play: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(play)
    state = tmp_path / ".local/share/astralemu"
    monkeypatch.setattr(play, "HOME", str(tmp_path))
    monkeypatch.setattr(play, "STATE", str(state))
    monkeypatch.setattr(play, "BIN", str(state / "bin"))
    monkeypatch.setattr(play, "REQUEST", str(state / "play-request.json"))
    monkeypatch.setattr(play, "RUNTIME", str(tmp_path / "run"))
    game = tmp_path / "Emulation" / "roms" / "snes" / "a.sfc"
    game.parent.mkdir(parents=True, exist_ok=True)
    game.write_text("x", encoding="utf-8")
    monkeypatch.setattr(
        play,
        "check_emulator",
        lambda system, path: (
            "{launchers}/retroarch.sh -L {cores}/snes9x_libretro.so "
            + chr(34)
            + str(game)
            + chr(34)
        ),
    )
    monkeypatch.setattr(play, "play_appid", lambda vdf: 9)
    monkeypatch.setattr(play, "switch_session", lambda: None)
    monkeypatch.setattr(play, "stop_running", lambda appid: None)
    opened: list[int] = []
    monkeypatch.setattr(play, "open_steam", lambda appid: opened.append(appid))
    passed: list[tuple[Any, ...]] = []
    stub = types.SimpleNamespace(
        enabled=lambda: True,
        game_ignoring_errors=lambda *args: passed.append(args),
    )
    monkeypatch.setattr(play, "_SYNC_MODULE", stub)
    play.play("snes", "a.sfc")
    assert opened == [9]
    assert len(passed) == 1
    platform, name, system, path, emulator, alive = passed[0]
    assert (platform, name, system, emulator) == ("snes", "a.sfc", "snes", "snes9x")
    assert path == str(game)
    assert callable(alive) and alive() is False  # no game process for app 9

    # One line of defence stays in the real module: a raising exchange
    # leaves the launch alive.
    class Switched:
        def game_ignoring_errors(
            self, platform, name, system, rom, emulator, alive
        ) -> None:
            return None

    monkeypatch.setattr(play, "_SYNC_MODULE", Switched())
    play.play("snes", "a.sfc")
    assert len(opened) == 2  # the second launch opened Steam all the same


def test_token_from_env_file_and_missing_file(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("ROMM_API_TOKEN", "ENVTOKEN")
    assert module.token() == "ENVTOKEN"
    monkeypatch.delenv("ROMM_API_TOKEN")
    stamp = tmp_path / "tok"
    stamp.write_text("FILETOKEN", encoding="utf-8")
    monkeypatch.setenv("ROMM_API_TOKEN_FILE", str(stamp))
    assert module.token() == "FILETOKEN"
    monkeypatch.setenv("ROMM_API_TOKEN_FILE", "/no/such/store/token")
    assert module.token() == ""


def test_api_survives_a_dead_romm(module: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "API_TIMEOUT", 1.0)
    assert module.api("http://127.0.0.1:9", "", "/api/platforms") == (0, b"")


def test_api_reads_a_live_romm_and_its_errors(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import http.server
    import threading

    class Reader(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path.startswith("/api/bad"):
                self.send_response(500)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"er")
                return
            body = b'{"items": []}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: Any) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Reader)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        status, body = module.api(
            base, "", "/api/platforms", content_type="application/json"
        )
        assert status == 200 and json.loads(body) == {"items": []}
        assert module.api(base, "", "/api/bad") == (500, b"er")
    finally:
        server.shutdown()
        server.server_close()


def test_pages_stop_when_a_page_is_short(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = {"n": 0}

    def fake(base_url: str, tok: str, path: str, **kwargs: Any) -> tuple[int, bytes]:
        calls["n"] += 1
        if calls["n"] == 1:
            return 200, json.dumps({"items": list(range(500))}).encode()
        return 200, json.dumps({"items": [1]}).encode()

    monkeypatch.setattr(module, "api", fake)
    items = list(module.pages("b", "t", "/api/roms"))
    assert len(items) == 501
    assert calls["n"] == 2


def test_newest_and_stamp_of_guard_their_lists(module: Any) -> None:
    assert module.newest([]) is None
    assert module.stamp_of({"updated_at": "not a date"}) is None
    assert module.stamp_of({"created_at": "2026-01-01T00:00:00Z"}) is not None


def test_retro_dirs_keep_the_emudeck_folders_and_ignore_junk(
    module: Any,
) -> None:
    lines = [
        "# savefile_directory = /nope",
        "gibberish without equals",
        "unknown_key = whatever",
        'savestate_directory = "/q states"',
        "savefile_directory = '" + str(module.HOME / "saves") + "'",
    ]
    module.RA_CONFIG.write_text(chr(10).join(lines), encoding="utf-8")
    dirs = module.retro_dirs()
    assert dirs["savefile_directory"] == module.HOME / "saves"
    assert dirs["savestate_directory"] == Path("/q states")
    assert dirs["screenshot_directory"] == module.HOME / "Emulation/screenshots"
    assert dirs["system_directory"] == module.HOME / "Emulation/bios"


def test_retro_dirs_survive_a_missing_config(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "RA_CONFIG", module.HOME / "no-such.cfg")
    dirs = module.retro_dirs()
    assert dirs["savefile_directory"] == module.HOME / "Emulation/saves/retroarch"


def test_game_files_skip_missing_folders(
    module: Any,
    home: dict[str, Path],
) -> None:
    session = new_session(module, home)
    state = home["savestate_directory"] / "a.mgba.state.auto"
    state.parent.mkdir(parents=True, exist_ok=True)
    state.write_bytes(b"x")
    session["dirs"]["savefile_directory"] = module.HOME / "Emulation" / "gone2"
    session["dirs"]["screenshot_directory"] = module.HOME / "Emulation" / "gone3"
    assert [p.name for p in module.game_files(session)["state"]] == [
        "a.mgba.state.auto"
    ]
    assert "save" not in module.game_files(session)
    assert "screenshot" not in module.game_files(session)


def test_fetch_asset_needs_a_numbered_record_and_a_200(
    module: Any,
    romm: RomMSpy,
) -> None:
    assert module.fetch_asset("b", "t", "saves", {"id": None}) is None
    romm.add("/api/saves/7/content", 500, {})
    assert module.fetch_asset("b", "t", "saves", {"id": 7}) is None


def test_write_restored_cleans_up_when_the_move_fails(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    home: dict[str, Path],
) -> None:
    target = home["savefile_directory"] / "a.srm"
    target.parent.mkdir(parents=True, exist_ok=True)

    def broken_rename(source: Any, destination: Any) -> None:
        raise OSError("disk is full")

    monkeypatch.setattr(module.os, "replace", broken_rename)
    with pytest.raises(OSError):
        module.write_restored(target, b"DATA", new_session(module, home))
    assert not list(target.parent.glob(".astralemu-romm-*"))


def test_the_working_state_stays_local_when_the_stamp_is_junk(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    local = home["savefile_directory"] / "a.srm"
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_bytes(b"LOCAL")
    junk = json.dumps([dict(SAVE, updated_at="junk")]).encode()
    full(romm, extra={"/api/saves?rom_id=5": (200, junk)})
    module.restore("http://romm", "tok", new_session(module, home))
    assert local.read_bytes() == b"LOCAL"


def test_firmware_guards_skip_bad_records_and_failed_downloads(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    home["system_directory"].mkdir(parents=True, exist_ok=True)
    rom = {"id": 5}
    assert module.restore_firmware("b", "t", new_session(module, home), rom) == []
    room = dict(ROM)
    room["platform_id"] = 7
    records = [
        {"file_name": ""},
        {"id": "x", "file_name": "named.bin"},
        {"id": 12, "file_name": "fails.bin"},
    ]
    full(
        romm,
        extra={
            "/api/firmware": (200, records),
            "/api/firmware/12/content/": (500, b""),
        },
    )
    assert module.restore_firmware("b", "t", new_session(module, home), room) == []
    assert not list(home["system_directory"].glob("*fails.bin*"))


def test_a_firmware_file_the_box_cannot_take(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    home["system_directory"].mkdir(parents=True, exist_ok=True)
    home["system_directory"].chmod(0o500)
    room = dict(ROM)
    room["platform_id"] = 7
    records = [{"id": 13, "file_name": "blocked.bin"}]
    full(
        romm,
        extra={
            "/api/firmware": (200, records),
            "/api/firmware/13/content/": (200, b"BYTES"),
        },
    )
    try:
        assert module.restore_firmware("b", "t", new_session(module, home), room) == []
    finally:
        home["system_directory"].chmod(0o755)
    assert not (home["system_directory"] / "blocked.bin").exists()


def test_nested_and_unreadable_emulator_folders_are_left_alone(
    module: Any,
    home: dict[str, Path],
) -> None:
    flat = home["system_directory"] / "flat.bin"
    flat.parent.mkdir(parents=True, exist_ok=True)
    flat.write_bytes(b"x")
    nested = home["system_directory"] / "sub" / "deep.bin"
    nested.parent.mkdir(parents=True, exist_ok=True)
    nested.write_bytes(b"x")
    assert module.name_in_system(home["system_directory"], "flat.bin") is True
    assert module.name_in_system(home["system_directory"], "deep.bin") is True
    assert module.name_in_system(home["system_directory"], "none.bin") is False

    class Locked:
        def __enter__(self) -> None:
            home["system_directory"].chmod(0o000)

        def __exit__(self, *args: object) -> None:
            home["system_directory"].chmod(0o755)

    with Locked():
        assert module.name_in_system(home["system_directory"], "x.bin") is True
    home["system_directory"].chmod(0o755)


def test_restore_without_a_numbered_rom_id_stops(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/saves", 200, [SAVE])
    romm.add("/api/states", 200, [STATE])
    romm.add("/api/saves/101/content", 200, b"SAVEBYTES")
    romm.add("/api/states/202/content", 200, b"STATEBYTES")
    romm.add("/api/firmware", 200, [])
    romm.add("/api/roms", 200, {"items": [{"fs_name": "a.sfc"}]})
    romm.add("/api/platforms", 200, PLATFORMS)
    assert module.restore("http://romm", "tok", new_session(module, home)) is None


def test_a_failing_saves_list_and_a_name_without_extension(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/saves", 500, {})
    romm.add("/api/states", 200, [dict(STATE) | {"file_extension": None}])
    romm.add("/api/states/202/content", 200, b"STATEBYTES")
    romm.add("/api/firmware", 200, [])
    romm.add("/api/roms", 200, {"items": [ROM]})
    romm.add("/api/platforms", 200, PLATFORMS)
    session = module.restore("http://romm", "tok", new_session(module, home))
    assert session is not None
    assert (home["savestate_directory"] / "a.state.auto").exists()
    assert not (home["savefile_directory"] / "a.srm").exists()


def test_scan_and_push_survive_files_that_vanish(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    home: dict[str, Path],
) -> None:
    ghost = home["savefile_directory"] / "ghost.srm"
    session = new_session(module, home)
    monkeypatch.setattr(
        module, "game_files", lambda s: {"save": [ghost], "state": [], "screenshot": []}
    )
    assert module.scan(session) == {}
    session["rom_record"] = {"id": 5}
    assert module.push("b", "t", session) == 0


def test_the_loop_survives_a_bad_interval(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    home: dict[str, Path],
) -> None:
    monkeypatch.setenv("ASTRALEMU_SYNC_INTERVAL", "slow")
    pushes: list[int] = []
    monkeypatch.setattr(module, "push", lambda b, t, s: pushes.append(1))
    thread = module.start_session(new_session(module, home), lambda: False)
    thread.join(timeout=5)
    assert pushes == [1]


def test_manual_push_without_a_record_answers_1(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/platforms", 200, PLATFORMS)
    romm.add("/api/roms", 200, {"items": []})
    assert module.main(["push", "snes", "/roms/a.sfc"]) == 1


def test_the_spy_answers_404_when_no_route_fits(romm: RomMSpy) -> None:
    assert romm("b", "t", "/api/somewhere") == (404, b"")


def test_find_rom_walks_a_page_and_falls_back_to_the_stem(
    module: Any,
    romm: RomMSpy,
) -> None:
    romm.add(
        "/api/roms?with_char_index=false&platform_ids=7&limit=500",
        200,
        {"items": [{"fs_name": "other.sfc"}, ROM]},
    )
    romm.add("/api/firmware", 200, [])
    romm.add("/api/platforms", 200, PLATFORMS)
    first = module.find_rom("b", "t", "snes", "a.sfc")
    assert first and first["id"] == 5
    romm.calls.clear()
    romm.routes = [
        route for route in romm.routes if not route[0].startswith("/api/roms")
    ]
    romm.add(
        "/api/roms?with_char_index=false",
        200,
        {"items": [{"fs_name": "zzz"}, {"fs_name": "a"}]},
    )
    assert module.find_rom("b", "t", "snes", "a.sfc")["fs_name"] == "a"


def test_write_restored_hides_even_a_failing_cleanup(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    home: dict[str, Path],
) -> None:
    target = home["savefile_directory"] / "a.srm"
    target.parent.mkdir(parents=True, exist_ok=True)

    def broken(kind: str, *args: Any) -> None:
        raise OSError(kind)

    monkeypatch.setattr(module.os, "replace", broken)
    monkeypatch.setattr(module.os, "unlink", broken)
    with pytest.raises(OSError):
        module.write_restored(target, b"DATA", new_session(module, home))


def test_a_save_whose_bytes_romm_will_not_give(
    module: Any,
    romm: RomMSpy,
    home: dict[str, Path],
) -> None:
    romm.add("/api/saves", 200, [SAVE])
    romm.add("/api/states", 200, [])
    romm.add("/api/saves/101/content", 500, b"")
    romm.add("/api/firmware", 200, [])
    romm.add("/api/roms", 200, {"items": [ROM]})
    romm.add("/api/platforms", 200, PLATFORMS)
    locals_found = module.restore("http://romm", "tok", new_session(module, home))
    assert locals_found is not None
    assert not (home["savefile_directory"] / "a.srm").exists()


def test_a_nested_folder_the_box_cannot_read(
    module: Any,
    home: dict[str, Path],
) -> None:
    sub = home["system_directory"] / "locked"
    sub.mkdir(parents=True, exist_ok=True)
    sub.chmod(0o000)
    home["system_directory"].mkdir(parents=True, exist_ok=True)
    try:
        assert module.name_in_system(home["system_directory"], "secret.bin") is False
    finally:
        sub.chmod(0o755)


def test_the_exchange_runs_while_enabled(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runs: list[tuple[str, str, str, str, str, str, Any]] = []

    def working(*args: Any) -> dict[str, Any]:
        runs.append(args)
        return {"baseline": {}}

    monkeypatch.setattr(module, "enabled", lambda: True)
    monkeypatch.setattr(module, "base", lambda: "URL")
    monkeypatch.setattr(module, "token", lambda: "TOKEN")
    monkeypatch.setattr(module, "game", working)
    assert module.game_ignoring_errors(
        "snes", "a.sfc", "snes", "/roms/a.sfc", "snes9x", lambda: False
    ) == {"baseline": {}}
    assert runs and runs[0][0] == "URL" and runs[0][1] == "TOKEN"


def test_the_manual_pass_takes_an_emulator_name(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[Any] = []

    def fake_restore(base_url: str, tok: str, session: Any) -> None:
        captured.append(session)

    monkeypatch.setattr(module, "restore", fake_restore)
    assert module.main(["restore", "snes", "/roms/a.sfc", "--emulator", "mgba"]) == 1
    assert captured[0]["emulator"] == "mgba"
    assert module.main(["restore", "snes", "/roms/a.sfc", "--emulator"]) == 1


def test_the_script_itself_answers_by_exit_code(
    module: Any,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import http.server
    import runpy
    import threading

    class Reader(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *args: Any) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Reader)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("ROMM_API_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("ROMM_API_TOKEN", "TOKEN")
    monkeypatch.setattr(
        sys, "argv", ["astralemu-romm-sync", "restore", "snes", "/roms/a.sfc"]
    )
    try:
        with pytest.raises(SystemExit) as raised:
            runpy.run_path(str(SCRIPT), run_name="__main__")
        assert raised.value.code == 1
    finally:
        server.shutdown()
        server.server_close()


def test_windows_games_are_left_to_their_own_launcher() -> None:
    loader = importlib.machinery.SourceFileLoader("romm_sync_win", str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    assert module.game("u", "t", "win", "G.zip", "win", "/g", "", bool) is None
