"""Tests for astralemu-menu: the RomM player's commands on the running game."""

import importlib.machinery
import importlib.util
import json
import signal
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
PNG = b"\x89PNG\r\n\x1a\npicture"


def load(name: str) -> Any:
    loader = importlib.machinery.SourceFileLoader(
        name.replace("-", "_") + "_under_test", str(BINARIES / name)
    )
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class Play:
    """The launcher, staged: one running game and everything asked of it."""

    PlayError = load("astralemu-play").PlayError

    def __init__(self, tmp_path: Path) -> None:
        self.REQUEST = str(tmp_path / "play-request.json")
        self.STATE = str(tmp_path / "state")
        self.pids = [999999999]
        self.calls: list[Any] = []

    def game_pids(self, appid: int) -> list[int]:
        return list(self.pids)

    def send(self, pids: list[int], number: int) -> None:
        self.calls.append(("signal", number))

    def stop_running(self, appid: int) -> None:
        self.calls.append(("stop", appid))

    def load_tool(self, name: str) -> Any:
        return load(name)

    def play(self, platform: str, name: str, account: str = "") -> None:
        self.calls.append(("play", platform, name, account))


class Sync:
    """The RomM exchange, staged."""

    def __init__(self, tmp_path: Path) -> None:
        self.states = tmp_path / "states"
        self.token_set = True
        self.rom: Any = {"id": 3}
        self.answer: tuple[int, bytes] = (
            200,
            json.dumps(
                [
                    {"id": 1, "file_name": "old", "updated_at": "2026-01-01"},
                    {"id": 2, "file_name": "new", "updated_at": "2026-02-01"},
                    {"id": "x"},
                ]
            ).encode(),
        )
        self.content: Any = b"state"
        self.accepts = True
        self.uploads: list[Any] = []
        self.written: list[tuple[Path, bytes]] = []

    def enabled(self) -> bool:
        return self.token_set

    def base(self) -> str:
        return "http://romm"

    def token(self) -> str:
        return "t"

    def find_rom(self, base: str, tok: str, platform: str, name: str) -> Any:
        return self.rom

    def api(self, base: str, tok: str, path: str) -> tuple[int, bytes]:
        return self.answer

    def fetch_asset(self, base: str, tok: str, kind: str, entry: Any) -> Any:
        return self.content

    def retro_dirs(self) -> dict[str, Path]:
        return {"savestate_directory": self.states}

    def write_restored(self, target: Path, data: bytes, session: Any) -> None:
        self.written.append((target, data))

    def upload(
        self, base: str, tok: str, kind: str, rom: int, emulator: str, path: Path
    ) -> bool:
        self.uploads.append((kind, rom, emulator, path.name, path.read_bytes()))
        return self.accepts


class SaveEnd:
    def __init__(self) -> None:
        self.port = 55355
        self.calls: list[Any] = []

    def play_overlay_path(self, play: Any) -> str:
        return "overlay"

    def retroarch_keys(self, path: str) -> tuple[bool, int]:
        return True, self.port

    def ra_command(self, port: int, command: str) -> None:
        self.calls.append(command)

    def run(self) -> None:
        self.calls.append("save_end")


@pytest.fixture
def menu() -> Any:
    return load("astralemu-menu")


def game(play: Play, **changes: Any) -> None:
    record = {
        "appid": 9,
        "platform": "snes",
        "name": "a.sfc",
        "path": "/roms/a.sfc",
        "emulator": "snes9x",
        "retroarch": True,
        **changes,
    }
    Path(play.REQUEST).write_text(json.dumps(record), encoding="utf-8")


def refused(play: Play, function: Any, *args: Any) -> int:
    with pytest.raises(play.PlayError) as caught:
        function(*args)
    return int(caught.value.status)


@pytest.mark.parametrize(
    "content", [None, "{broken", "[1]", "{}", '{"appid": "9"}', '{"appid": 9}']
)
def test_no_running_game_is_refused(
    menu: Any, tmp_path: Path, content: str | None
) -> None:
    play = Play(tmp_path)
    play.pids = []
    if content is not None:
        Path(play.REQUEST).write_text(content, encoding="utf-8")
    assert refused(play, menu.record, play) == 409


def test_stopped_reads_the_process_state(menu: Any) -> None:
    assert menu.stopped(1) is False
    assert menu.stopped(999999999) is False


def test_a_retroarch_game_offers_everything(menu: Any, tmp_path: Path) -> None:
    play, sync = Play(tmp_path), Sync(tmp_path)
    game(play)
    found = menu.act(play, sync, SaveEnd(), "describe")
    assert found["rom_id"] == 3
    assert [s["file_name"] for s in found["states"]] == ["new", "old"]
    assert "load_state" in found["actions"] and "screenshot" in found["actions"]
    assert found["controls"] == {"platform": "snes", "core": "snes9x"}


@pytest.mark.parametrize("rom", [None, {"id": "x"}, "off"])
def test_without_a_romm_record_nothing_romm_is_offered(
    menu: Any, tmp_path: Path, rom: Any
) -> None:
    play, sync = Play(tmp_path), Sync(tmp_path)
    sync.token_set = rom != "off"
    sync.rom = rom
    game(play, retroarch=False)
    found = menu.act(play, sync, SaveEnd(), "describe")
    assert found == {
        "actions": ["pause", "restart", "save_quit", "exit"],
        "states": [],
        "rom_id": None,
        "controls": None,
        "options": {"engine": None, "choices": {}},
    }


def test_an_unreadable_state_list_is_empty(menu: Any, tmp_path: Path) -> None:
    sync = Sync(tmp_path)
    sync.answer = (500, b"no")
    assert menu.states_of(sync, {"id": 3}) == []
    assert menu.states_of(sync, None) == []


@pytest.mark.parametrize(
    "action,command",
    [
        ("pause", "PAUSE_TOGGLE"),
        ("restart", "RESET"),
        ("fast_forward", "FAST_FORWARD"),
        ("quick_save", "SAVE_STATE"),
        ("quick_load", "LOAD_STATE"),
    ],
)
def test_retroarch_is_commanded(
    menu: Any, tmp_path: Path, action: str, command: str
) -> None:
    play, save = Play(tmp_path), SaveEnd()
    game(play)
    assert menu.act(play, Sync(tmp_path), save, action) == {"ok": True}
    assert save.calls == [command]


def test_retroarch_without_a_port_is_refused(menu: Any, tmp_path: Path) -> None:
    play, save = Play(tmp_path), SaveEnd()
    save.port = 0
    game(play)
    assert refused(play, menu.act, play, Sync(tmp_path), save, "pause") == 503


def test_what_an_emulator_cannot_do_is_refused(menu: Any, tmp_path: Path) -> None:
    play = Play(tmp_path)
    game(play, retroarch=False)
    assert refused(play, menu.act, play, Sync(tmp_path), SaveEnd(), "quick_save") == 422


def test_exit_save_and_restart(menu: Any, tmp_path: Path) -> None:
    play, save = Play(tmp_path), SaveEnd()
    game(play, retroarch=False, account="42")
    sync = Sync(tmp_path)
    menu.act(play, sync, save, "exit")
    menu.act(play, sync, save, "save_quit")
    menu.act(play, sync, save, "restart")
    thaw = ("signal", signal.SIGCONT)
    assert play.calls == [
        thaw,
        ("stop", 9),
        thaw,
        thaw,
        ("play", "snes", "a.sfc", "42"),
    ]
    assert save.calls == ["save_end"]


@pytest.mark.parametrize(
    "frozen,number", [(False, signal.SIGSTOP), (True, signal.SIGCONT)]
)
def test_pause_toggles_a_standalone(
    menu: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    frozen: bool,
    number: int,
) -> None:
    play = Play(tmp_path)
    game(play, retroarch=False)
    monkeypatch.setattr(menu, "stopped", lambda pid: frozen)
    menu.act(play, Sync(tmp_path), SaveEnd(), "pause")
    assert play.calls == [("signal", number)]


def test_a_state_of_the_game_is_put_in_the_slot_and_loaded(
    menu: Any, tmp_path: Path
) -> None:
    play, sync, save = Play(tmp_path), Sync(tmp_path), SaveEnd()
    game(play)
    menu.act(play, sync, save, "load_state", 2)
    assert sync.written == [(sync.states / "a.state", b"state")]
    assert save.calls == ["LOAD_STATE"]
    assert refused(play, menu.act, play, sync, save, "load_state", 8) == 404
    sync.content = None
    assert refused(play, menu.act, play, sync, save, "load_state", 2) == 502


def test_a_screenshot_is_filed_under_the_game(menu: Any, tmp_path: Path) -> None:
    play, sync = Play(tmp_path), Sync(tmp_path)
    game(play)
    assert menu.screenshot(play, sync, PNG) == {"ok": True}
    kind, rom, emulator, name, data = sync.uploads[0]
    assert (kind, rom, emulator, data) == ("screenshots", 3, "snes9x", PNG)
    assert name.startswith("a.") and name.endswith(".png")
    assert refused(play, menu.screenshot, play, sync, b"GIF89a") == 400
    sync.accepts = False
    assert refused(play, menu.screenshot, play, sync, PNG) == 502
    sync.rom = None
    assert refused(play, menu.screenshot, play, sync, PNG) == 503


def test_a_picture_that_vanishes_is_a_refusal(menu: Any, tmp_path: Path) -> None:
    play, sync = Play(tmp_path), Sync(tmp_path)
    game(play, emulator=None)

    def gone(*args: Any) -> bool:
        raise FileNotFoundError

    sync.upload = gone  # type: ignore[method-assign,assignment]
    assert refused(play, menu.screenshot, play, sync, PNG) == 502
