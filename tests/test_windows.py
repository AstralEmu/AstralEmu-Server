"""Tests for astralemu-windows: unpacking, Proton choice and the save exchange."""

import importlib.machinery
import importlib.util
import io
import json
import os
import runpy
import signal
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
SCRIPT = BINARIES / "astralemu-windows"


@pytest.fixture
def win(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_windows", str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    monkeypatch.setattr(module, "HOME", tmp_path)
    for name in ("ASTRALEMU_WIN_STORE", "ASTRALEMU_WIN_EXE", "ASTRALEMU_PROTON"):
        monkeypatch.delenv(name, raising=False)
    return module


def archive(path: Path, members: dict[str, str]) -> Path:
    with zipfile.ZipFile(path, "w") as handle:
        for name, text in members.items():
            handle.writestr(name, text)
    return path


def put(path: Path, text: str = "x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def installed(win: Any, tmp_path: Path) -> Path:
    source = archive(
        tmp_path / "G.zip", {"Game.exe": "e", "www/save/file1.sav": "shipped"}
    )
    return win.install(source)


def test_the_archive_is_unpacked_once(win: Any, tmp_path: Path) -> None:
    home = installed(win, tmp_path)
    assert home == tmp_path / "Emulation/storage/windows/G"
    put(home / "game/marker")
    assert win.install(tmp_path / "G.zip") == home
    assert (home / "game/marker").is_file()
    assert win.save_files(home).keys() == {"game/marker"}


def test_a_new_library_file_keeps_what_the_player_changed(
    win: Any, tmp_path: Path
) -> None:
    home = installed(win, tmp_path)
    put(home / "game/www/save/file1.sav", "played")
    archive(tmp_path / "G.zip", {"Game.exe": "new", "www/save/file1.sav": "shipped2"})
    win.install(tmp_path / "G.zip")
    assert (home / "game/Game.exe").read_text() == "new"
    assert (home / "game/www/save/file1.sav").read_text() == "played"
    assert list(home.glob("game.previous-*/Game.exe"))


def test_folders_and_programs_install_and_other_files_do_not(
    win: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ASTRALEMU_WIN_STORE", str(tmp_path / "store"))
    put(tmp_path / "Folder/a.exe")
    assert (win.install(tmp_path / "Folder") / "game/a.exe").is_file()
    assert (win.install(put(tmp_path / "Solo.exe")) / "game/Solo.exe").is_file()
    with pytest.raises(win.GameError):
        win.install(put(tmp_path / "notes.txt"))
    with pytest.raises(win.GameError):
        win.install(archive(tmp_path / "bad.zip", {"../out": "x"}))


def test_noise_and_links_are_not_saves(win: Any, tmp_path: Path) -> None:
    home = installed(win, tmp_path)
    user = home / "prefix/pfx" / win.USER
    put(user / "AppData/Local/g/Cache/blob")
    put(user / "AppData/Local/g/BrowserMetrics/heavy.pma")
    put(user / "AppData/Local/g/GraphiteDawnCache/index")
    put(user / "AppData/Local/g/dxvk/state.bin")
    put(user / "AppData/Local/g/debug.log")
    put(user / "Documents/slot1")
    os.symlink(tmp_path / "G.zip", user / "Documents/link")
    assert list(win.save_files(home)) == ["user/Documents/slot1"]


def test_the_program_is_the_shallowest_game(
    win: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    game = tmp_path / "game"
    with pytest.raises(win.GameError):
        win.pick_program(game)
    put(game / "www/Game.exe")
    put(game / "unins000.exe")
    put(game / "Other.exe", "bigger" * 9)
    put(game / "Game.exe")
    assert win.pick_program(game) == game / "Game.exe"
    monkeypatch.setenv("ASTRALEMU_WIN_EXE", "Other.exe")
    assert win.pick_program(game) == game / "Other.exe"
    monkeypatch.setenv("ASTRALEMU_WIN_EXE", "no.exe")
    with pytest.raises(win.GameError):
        win.pick_program(game)


def test_the_newest_proton_runs_inside_its_runtime(
    win: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    apps = tmp_path / ".local/share/Steam/steamapps"
    with pytest.raises(win.GameError):
        win.proton_command(Path("g.exe"))
    put(apps / "common/Proton 9.0/proton")
    new = apps / "common/Proton 11.0"
    put(new / "proton")
    plain = win.proton_command(Path("g.exe"))
    assert plain == [str(new / "proton"), "waitforexitandrun", "g.exe"]
    put(new / "toolmanifest.vdf", '"require_tool_appid" "42"')
    with pytest.raises(win.GameError):
        win.proton_command(Path("g.exe"))
    other = tmp_path / "library"
    put(apps / "libraryfolders.vdf", f'"path" "{other}"')
    put(other / "steamapps/appmanifest_42.acf", '"installdir" "RT"')
    command = win.proton_command(Path("g.exe"))
    assert command[0] == str(other / "steamapps/common/RT/_v2-entry-point")
    assert command[-1] == "g.exe"
    monkeypatch.setenv("ASTRALEMU_PROTON", str(apps / "common/Proton 9.0"))
    assert win.proton_command(Path("g.exe"))[0].endswith("9.0/proton")


class Sync:
    """A RomM stand-in keeping the uploaded archive."""

    def __init__(self) -> None:
        self.entries: list[dict[str, Any]] = []
        self.data: bytes | None = None
        self.accepts = True
        self.uploads = 0
        self.record: dict[str, int] | None = {"id": 3}
        self.on = True

    def enabled(self) -> bool:
        return self.on

    def base(self) -> str:
        return "http://romm"

    def token(self) -> str:
        return "t"

    def find_rom(self, *_args: str) -> dict[str, int] | None:
        return self.record

    def api(self, *_args: str) -> tuple[int, bytes]:
        return 200, json.dumps(self.entries).encode()

    def newest(self, entries: list) -> Any:
        return entries[-1] if entries else None

    def stamp_of(self, entry: dict) -> float:
        return entry["stamp"]

    def fetch_asset(self, *_args: Any) -> bytes | None:
        return self.data

    def upload(self, *args: Any) -> bool:
        self.uploads += 1
        if self.accepts:
            self.data = args[-1].read_bytes()
        return self.accepts


def test_saves_go_to_romm_once_and_come_back(win: Any, tmp_path: Path) -> None:
    home = installed(win, tmp_path)
    sync = Sync()
    saves = win.Saves(sync, home, tmp_path / "G.zip")
    saves.push()
    assert sync.uploads == 0
    save = put(home / "game/www/save/file1.sav", "played")
    sync.accepts = False
    saves.push()
    sync.accepts = True
    saves.push()
    saves.push()
    assert sync.uploads == 2

    # Another box, or this one after a reset: RomM's copy is newer.
    save.write_text("older", encoding="utf-8")
    os.utime(save, (1, 1))
    sync.entries = [{"file_name": saves.name, "stamp": 2e9}]
    saves.restore()
    assert save.read_text() == "played"
    assert [p.read_text() for p in home.glob("backup/*/game/www/save/*")] == ["older"]
    saves.push()
    assert sync.uploads == 2
    # The local copy is now as new as RomM's: nothing is replaced.
    save.write_text("mine", encoding="utf-8")
    os.utime(save, (3e9, 3e9))
    saves.restore()
    assert save.read_text() == "mine"


def test_restore_without_an_archive_changes_nothing(win: Any, tmp_path: Path) -> None:
    home = installed(win, tmp_path)
    sync = Sync()
    saves = win.Saves(sync, home, tmp_path / "G.zip")
    saves.restore()
    sync.entries = [{"file_name": saves.name, "stamp": 2e9}]
    saves.restore()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as handle:
        handle.writestr("elsewhere/x", "x")
        handle.writestr("user/Documents/new", "n")
    sync.data = buffer.getvalue()
    saves.restore()
    assert list(win.save_files(home)) == ["user/Documents/new"]


def test_romm_failures_never_stop_the_game(
    win: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    def fail() -> None:
        raise OSError("down")

    assert win.guarded(fail) is None
    assert "down" in capsys.readouterr().err
    sync = Sync()
    monkeypatch.setattr(win, "sync_module", lambda: sync)
    home = installed(win, tmp_path)
    assert win.open_saves(home, tmp_path / "G.zip").rom_id == 3
    sync.record = None
    assert win.open_saves(home, tmp_path / "G.zip") is None
    sync.on = False
    assert win.open_saves(home, tmp_path / "G.zip") is None


def test_the_real_exchange_module_loads(win: Any) -> None:
    assert win.sync_module().SYNC_INTERVAL == 300


def test_the_game_is_pushed_while_it_runs_and_at_the_end(
    win: Any, tmp_path: Path
) -> None:
    pushes: list[int] = []
    saves = type("S", (), {"push": lambda self: pushes.append(1)})()
    command = [sys.executable, "-c", "import time; time.sleep(0.4)"]
    before = signal.getsignal(signal.SIGTERM), signal.getsignal(signal.SIGINT)
    try:
        assert win.run(command, dict(os.environ), tmp_path, saves, 0.1) == 0
        assert len(pushes) >= 2
        assert win.run(command, dict(os.environ), tmp_path, None, 0.1) == 0
        # A stop request reaches the game's own process group.
        signal.getsignal(signal.SIGTERM)
        sleeper = [
            sys.executable,
            "-c",
            "import os, signal, time; "
            + "os.kill(os.getppid(), signal.SIGTERM); time.sleep(30)",
        ]
        assert win.run(sleeper, dict(os.environ), tmp_path, None, 60) == -15
    finally:
        signal.signal(signal.SIGTERM, before[0])
        signal.signal(signal.SIGINT, before[1])


def test_main_starts_proton_with_the_game_prefix(
    win: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    assert win.main([]) == 2
    assert win.main([str(tmp_path / "gone.zip")]) == 1
    source = archive(tmp_path / "G.zip", {"Game.exe": "e"})
    monkeypatch.setattr(win, "proton_command", lambda program: ["proton", str(program)])
    seen: list[Any] = []

    def fake_run(*args: Any) -> int:
        seen.append(args)
        return 0

    monkeypatch.setattr(win, "run", fake_run)
    restored: list[int] = []
    fake = type("S", (), {"restore": lambda self: restored.append(1)})()
    monkeypatch.setattr(win, "open_saves", lambda *_args: fake)
    monkeypatch.setenv("SteamAppId", "7")
    assert win.main([str(source)]) == 0
    _command, env, _cwd, saves, interval = seen[0]
    assert env["STEAM_COMPAT_DATA_PATH"].endswith("windows/G/prefix")
    assert env["SteamGameId"] == "7"
    assert (saves, restored, interval) == (fake, [1], 300.0)
    monkeypatch.setattr(win, "open_saves", lambda *_args: None)
    assert win.main([str(source)]) == 0
    assert "gone.zip" in capsys.readouterr().err


def test_the_script_runs_on_its_own() -> None:
    result = subprocess.run([str(SCRIPT)], capture_output=True, check=False)
    assert result.returncode == 2


def test_run_as_a_program(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", [str(SCRIPT)])
    with pytest.raises(SystemExit) as stop:
        runpy.run_path(str(SCRIPT), run_name="__main__")
    assert stop.value.code == 2
