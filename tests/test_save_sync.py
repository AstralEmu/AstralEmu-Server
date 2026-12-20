"""Tests for astralemu-save-sync: Switch saves shared by Ryujinx and Eden."""

import importlib.machinery
import importlib.util
import os
import runpy
import signal
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any, Self

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "docker/steam/rootfs/usr/local/bin/astralemu-save-sync"
TITLE = "0100B99019412000"
# A user id as profiles.dat holds it, and as Eden names its folder (measured).
UUID = bytes(
    [0xF1, 0x01, 0x0B, 0x52, 0x74, 0x53, 0x3D, 0xC1]
    + [0xDD, 0x61, 0x33, 0x2D, 0xB9, 0xE2, 0x9F, 0x95]
)
USER = "959FE2B92D3361DDC13D5374520B01F1"
SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


@pytest.fixture(scope="module")
def sync() -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_save_sync", str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.setenv("HOME", str(tmp_path))
    for name in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "RYUJINX_CONFIG_DIR"):
        monkeypatch.delenv(name, raising=False)
    previous = {number: signal.getsignal(number) for number in SIGNALS}
    yield
    for number, handler in previous.items():
        signal.signal(number, handler)


def put(path: Path, data: bytes, age: int = 0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    if age:
        os.utime(path, (age, age))


def profile(home: Path, user: bytes = UUID) -> None:
    nand = home / ".local/share/eden/nand"
    put(
        nand / "system/save/8000000000000010/su/avators/profiles.dat",
        bytes(16) + user + bytes(184),
    )


def slot(home: Path, name: str, kind: int = 1) -> Path:
    folder = home / ".config/Ryujinx/bis/user/save" / name
    head = int(TITLE, 16).to_bytes(8, "little") + bytes(24) + bytes([kind])
    put(folder / "ExtraData0", head)
    (folder / "0").mkdir()
    (folder / "1").mkdir()
    return folder


def eden_save(home: Path, user: str = USER, title: str = TITLE) -> Path:
    return home / ".local/share/eden/nand/user/save/0000000000000000" / user / title


def go(sync: Any, home: Path) -> None:
    sync.sync_all({"HOME": str(home)})


def test_saves_travel_both_ways_and_replaced_copies_are_kept(
    sync: Any, tmp_path: Path
) -> None:
    profile(tmp_path)
    folder = slot(tmp_path, "0000000000000001")
    put(folder / "0/option_data.sav", b"first")
    go(sync, tmp_path)
    target = eden_save(tmp_path) / "option_data.sav"
    assert target.read_bytes() == b"first"

    put(target, b"played on eden", age=1)  # older clock, but the only change
    go(sync, tmp_path)
    assert (folder / "0/option_data.sav").read_bytes() == b"played on eden"
    assert (folder / "1/option_data.sav").read_bytes() == b"played on eden"
    kept = (tmp_path / ".local/share/astralemu/save-backups").rglob("*.sav")
    assert [p.read_bytes() for p in kept] == [b"first"]

    put(folder / "0/option_data.sav", b"played on ryujinx", age=1)
    go(sync, tmp_path)
    assert target.read_bytes() == b"played on ryujinx"

    go(sync, tmp_path)  # nothing changed any more: identical sides are left alone
    assert target.read_bytes() == b"played on ryujinx"
    kept_count = len(
        list((tmp_path / ".local/share/astralemu/save-backups").glob("*/*"))
    )
    assert kept_count == 1


@pytest.mark.parametrize(("ours", "theirs", "winner"), [(2, 1, b"r"), (1, 2, b"e")])
def test_when_both_changed_the_newest_wins(
    sync: Any, tmp_path: Path, ours: int, theirs: int, winner: bytes
) -> None:
    profile(tmp_path)
    folder = slot(tmp_path, "0000000000000001")
    put(folder / "0/a", b"r", age=ours)
    put(eden_save(tmp_path) / "a", b"e", age=theirs)
    go(sync, tmp_path)
    assert (folder / "0/a").read_bytes() == winner
    assert (eden_save(tmp_path) / "a").read_bytes() == winner


def test_an_empty_side_never_erases_the_other(sync: Any, tmp_path: Path) -> None:
    profile(tmp_path)
    folder = slot(tmp_path, "0000000000000001")
    (folder / "0").rmdir()  # only the working copy exists
    put(eden_save(tmp_path) / "a", b"e")
    go(sync, tmp_path)
    assert (folder / "0/a").read_bytes() == b"e"


def test_device_saves_other_kinds_second_users_and_eden_only_titles(
    sync: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    profile(tmp_path)
    put(slot(tmp_path, "0000000000000001", kind=3) / "0/a", b"device")
    put(slot(tmp_path, "0000000000000002", kind=2) / "0/a", b"cache")
    put(slot(tmp_path, "0000000000000003") / "0/a", b"one")
    put(slot(tmp_path, "0000000000000004") / "0/a", b"two")
    (tmp_path / ".config/Ryujinx/bis/user/save/0000000000000005").mkdir()
    put(eden_save(tmp_path, title="0100000000000001") / "a", b"eden only")
    leftover = eden_save(tmp_path).with_name(TITLE + ".sync-new")
    leftover.mkdir(parents=True)
    go(sync, tmp_path)
    assert (eden_save(tmp_path, "0" * 32) / "a").read_bytes() == b"device"
    assert (eden_save(tmp_path) / "a").read_bytes() == b"one"
    assert not leftover.exists()
    errors = capsys.readouterr().err
    assert "several Ryujinx users" in errors
    assert "0100000000000001: start it once in Ryujinx" in errors


@pytest.mark.parametrize("user", [None, bytes(16)])
def test_nothing_is_touched_before_eden_has_a_user(
    sync: Any, tmp_path: Path, user: bytes | None
) -> None:
    if user is not None:
        profile(tmp_path, user)
    go(sync, tmp_path)
    assert not (tmp_path / ".local/share/astralemu").exists()


def test_eden_settings_move_the_save_folder(sync: Any, tmp_path: Path) -> None:
    profile(tmp_path)
    setting = f"save_directory={tmp_path / 'elsewhere'}\n"
    put(tmp_path / ".config/eden/qt-config.ini", setting.encode())
    put(slot(tmp_path, "0000000000000001") / "0/a", b"x")
    go(sync, tmp_path)
    moved = tmp_path / "elsewhere/user/save/0000000000000000" / USER / TITLE
    assert (moved / "a").read_bytes() == b"x"


def test_run_synchronises_around_the_game(sync: Any, tmp_path: Path) -> None:
    profile(tmp_path)
    folder = slot(tmp_path, "0000000000000001")
    put(folder / "0/a", b"before")
    game = f"printf after > '{eden_save(tmp_path)}/a'; exit 7"
    assert sync.main(["run", "--", "sh", "-c", game]) == 7
    assert (folder / "0/a").read_bytes() == b"after"


def test_stop_reaches_the_game_and_saves_are_still_synchronised(
    sync: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    handlers: dict[int, Any] = {}
    monkeypatch.setattr(sync.signal, "signal", handlers.__setitem__)
    calls: list[int] = []
    sent: list[int] = []
    monkeypatch.setattr(sync, "try_sync", lambda env: calls.append(1))

    class Game:
        def __init__(self, command: list[str]) -> None:
            handlers[signal.SIGTERM](signal.SIGTERM, None)  # no game yet

        def __enter__(self) -> Self:
            return self

        def __exit__(self, *error: object) -> None:
            return None

        def send_signal(self, number: int) -> None:
            sent.append(number)
            raise ProcessLookupError

        def wait(self) -> int:
            handlers[signal.SIGTERM](signal.SIGTERM, None)
            return -signal.SIGTERM

    monkeypatch.setattr(sync.subprocess, "Popen", Game)
    assert sync.run(["game"], {}) == 128 + signal.SIGTERM
    assert sent == [signal.SIGTERM]
    assert len(calls) == 2


def test_a_broken_state_is_reported_and_does_not_block(
    sync: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    profile(tmp_path)
    put(tmp_path / ".local/share/astralemu/save-sync.json", b"{")
    sync.try_sync({"HOME": str(tmp_path)})
    assert "saves NOT synchronised" in capsys.readouterr().err


def test_command_line(sync: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    assert sync.main([]) == 0
    assert sync.main(["nope"]) == 2
    monkeypatch.setattr(sys, "argv", [str(SCRIPT), "sync"])
    with pytest.raises(SystemExit) as status:
        runpy.run_path(str(SCRIPT), run_name="__main__")
    assert status.value.code == 0
