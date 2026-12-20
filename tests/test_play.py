"""Tests for astralemu-play: the endpoint, the shortcut and the launcher."""

import http.client
import importlib.machinery
import importlib.util
import json
import os
import runpy
import signal
import socket
import subprocess
import sys
import threading
import types
from collections.abc import Iterator
from pathlib import Path
from typing import Any, Self

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
PLAY = BINARIES / "astralemu-play"


def load() -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_play", str(PLAY))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


@pytest.fixture
def play(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    module = load()
    state = tmp_path / ".local/share/astralemu"
    monkeypatch.setattr(module, "HOME", str(tmp_path))
    monkeypatch.setattr(module, "STATE", str(state))
    monkeypatch.setattr(module, "BIN", str(state / "bin"))
    monkeypatch.setattr(module, "REQUEST", str(state / "play-request.json"))
    monkeypatch.setattr(module, "RUNTIME", str(tmp_path / "run"))
    for name in (
        "ROMM_ROMS_DIR",
        "ASTRALEMU_PLAY_NAME",
        "ASTRALEMU_SESSION_SWITCH",
        "ASTRALEMU_STOP_SECONDS",
        "ASTRALEMU_DISPLAY_MIN",
        "ASTRALEMU_DISPLAY_MAX",
        "ASTRALEMU_DISPLAY_MODE",
        "ASTRALEMU_DISPLAY_REFRESH",
        "ASTRALEMU_DISPLAY_SECONDS",
    ):
        monkeypatch.delenv(name, raising=False)
    return module


def rom(tmp_path: Path, relative: str) -> Path:
    path = tmp_path / "Emulation" / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x", encoding="utf-8")
    return path


def account(tmp_path: Path, number: str = "42") -> Path:
    folder = tmp_path / ".local/share/Steam/userdata" / number / "config"
    folder.mkdir(parents=True)
    return folder


def steam_stopped(module: Any, monkeypatch: pytest.MonkeyPatch, code: int = 1) -> None:
    monkeypatch.setattr(
        module.subprocess,
        "run",
        lambda *args, **kwargs: types.SimpleNamespace(returncode=code),
    )


def refusal(module: Any, function: Any, *args: Any) -> tuple[int, str]:
    with pytest.raises(module.PlayError) as caught:
        function(*args)
    return caught.value.status, str(caught.value)


def test_platform_aliases_come_from_the_view_script(play: Any) -> None:
    aliases = play.platform_aliases()
    assert aliases["3ds"] == "n3ds"
    assert aliases["ngc"] == "gc"
    assert aliases["switch-2"] == "switch2"
    assert aliases["sms"] == "mastersystem"
    assert aliases["atari-xegs"] == "atarixe"
    assert aliases["neo-geo-x"] == "neogeo"
    assert len(aliases) == 66


@pytest.mark.parametrize(
    "platform,name",
    [
        ("../snes", "a.sfc"),
        ("SNES", "a.sfc"),
        (None, "a.sfc"),
        ("snes", "../a.sfc"),
        ("snes", ".."),
        ("snes", ""),
        ("snes", "a\0b"),
        ("snes", 3),
    ],
)
def test_invalid_input_is_refused(play: Any, platform: Any, name: Any) -> None:
    assert refusal(play, play.resolve_game, platform, name)[0] == 400


def test_resolves_in_the_view_then_in_the_romm_folders(
    play: Any, tmp_path: Path
) -> None:
    viewed = rom(tmp_path, "roms/n3ds/a.3ds")
    stored = rom(tmp_path, "romm/snes/b.sfc")
    assert play.resolve_game("3ds", "a.3ds") == ("n3ds", str(viewed))
    assert play.resolve_game("snes", "b.sfc") == ("snes", str(stored))
    assert refusal(play, play.resolve_game, "snes", "c.sfc")[0] == 404


def test_a_link_out_of_the_rom_folders_is_refused(play: Any, tmp_path: Path) -> None:
    outside = tmp_path / "secret"
    outside.write_text("x", encoding="utf-8")
    rom(tmp_path, "roms/snes/keep")
    rom(tmp_path, "romm/snes/real.sfc")
    (tmp_path / "Emulation/roms/snes/bad.sfc").symlink_to(outside)
    (tmp_path / "Emulation/roms/snes/good.sfc").symlink_to(
        tmp_path / "Emulation/romm/snes/real.sfc"
    )
    assert refusal(play, play.resolve_game, "snes", "bad.sfc")[0] == 400
    assert play.resolve_game("snes", "good.sfc")[0] == "snes"


def test_a_folder_game_prefers_its_playlist(play: Any, tmp_path: Path) -> None:
    for name in ("d1.cue", "d2.cue", "d1.bin", "game.m3u"):
        rom(tmp_path, "roms/psx/Game/" + name)
    assert play.resolve_game("psx", "Game")[1].endswith("game.m3u")


def test_a_folder_game_follows_the_system_extensions(play: Any, tmp_path: Path) -> None:
    metadata = rom(tmp_path, "roms/switch/metadata.txt")
    metadata.write_text("name: x\nextensions: nsp, .XCI\n", encoding="utf-8")
    for name in (
        "readme.txt",
        "b.nsp",
        "a.xci",
        "update/0.nsp",
        "DLC/0.nsp",
        ".hidden/0.nsp",
        ".0.nsp",
        "metadata.txt",
    ):
        rom(tmp_path, "roms/switch/Game/" + name)
    assert play.resolve_game("switch", "Game")[1].endswith("Game/a.xci")


def test_a_folder_without_metadata_takes_its_first_file(
    play: Any, tmp_path: Path
) -> None:
    rom(tmp_path, "romm/wiiu/Game/code/game.rpx")
    assert play.resolve_game("wiiu", "Game")[1].endswith("game.rpx")
    metadata = rom(tmp_path, "romm/wiiu/metadata.txt")
    metadata.write_text("name: x\n", encoding="utf-8")
    assert play.resolve_game("wiiu", "Game")[1].endswith("game.rpx")


def test_a_folder_with_nothing_to_start(play: Any, tmp_path: Path) -> None:
    rom(tmp_path, "roms/psx/Game/update/a.bin")
    assert refusal(play, play.resolve_game, "psx", "Game")[0] == 422


def test_tool_prefers_the_copy_in_the_home(play: Any, tmp_path: Path) -> None:
    assert play.tool("astralemu-launch") == str(BINARIES / "astralemu-launch")
    copy = tmp_path / ".local/share/astralemu/bin/astralemu-launch"
    copy.parent.mkdir(parents=True)
    copy.write_text("x", encoding="utf-8")
    copy.chmod(0o755)
    assert play.tool("astralemu-launch") == str(copy)


def test_check_emulator_asks_the_launcher(play: Any, tmp_path: Path) -> None:
    launchers = tmp_path / "Emulation/tools/launchers"
    launchers.mkdir(parents=True)
    emulator = launchers / "azahar.sh"
    emulator.write_text("#!/bin/sh\n", encoding="utf-8")
    emulator.chmod(0o755)
    rules = tmp_path / ".local/share/astralemu"
    rules.mkdir(parents=True)
    (rules / "emulators.conf").write_text(
        'n3ds\t*\t{launchers}/azahar.sh "{rom}"\thost\n', encoding="utf-8"
    )
    stale = tmp_path / ".local/share/astralemu/bin/astralemu-launch"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    stale.chmod(0o755)
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("HOME", str(tmp_path))
        play.check_emulator("n3ds", "/roms/a.3ds")
        status, message = refusal(play, play.check_emulator, "unknown", "/roms/a")
    assert status == 422
    assert "unknown" in message


def test_install_adds_the_one_shortcut_and_the_launchers(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = account(tmp_path)
    second = account(tmp_path, "43")
    account(tmp_path, "0")
    (tmp_path / ".local/share/Steam/userdata/anonymous").mkdir()
    vdf = play.shortcuts_module()
    vdf.write_shortcuts(
        str(second / "shortcuts.vdf"),
        [(0x00, "0", [(0x02, "appid", 7), (0x01, "AppName", "Other")])],
    )
    steam_stopped(play, monkeypatch)
    assert play.main(["--install"]) == 0
    written = (first / "shortcuts.vdf").read_bytes()
    assert play.main(["--install"]) == 0
    assert (first / "shortcuts.vdf").read_bytes() == written
    assert (tmp_path / ".local/share/astralemu/bin/astralemu-play").is_file()
    assert (tmp_path / ".local/share/astralemu/bin/astralemu-launch").is_file()
    _data, root = vdf.read_shortcuts(str(second / "shortcuts.vdf"))
    assert len(root) == 2
    fields = {f[1]: f[2] for f in root[1][2]}
    assert fields["AppName"] == "AstralEmu Play"
    assert fields["Exe"] == f'"{play.STATE}/bin/astralemu-play"'
    assert play.play_appid(vdf) == fields["appid"]


def test_install_leaves_what_it_cannot_rewrite(
    play: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    broken = account(tmp_path) / "shortcuts.vdf"
    broken.write_bytes(b"nonsense")
    odd = account(tmp_path, "43") / "shortcuts.vdf"
    vdf = play.shortcuts_module()
    vdf.write_shortcuts(str(odd), [])
    monkeypatch.setattr(vdf, "write_map", lambda fields: b"changed")
    monkeypatch.setattr(play, "shortcuts_module", lambda: vdf)
    steam_stopped(play, monkeypatch)
    before = odd.read_bytes()
    assert play.install() == 0
    assert broken.read_bytes() == b"nonsense"
    assert odd.read_bytes() == before
    errors = capsys.readouterr().err
    assert "left alone" in errors and "round-trip" in errors


def test_install_does_not_touch_the_file_of_a_running_steam(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = account(tmp_path)
    steam_stopped(play, monkeypatch, 0)
    assert play.install() == 0
    assert not (folder / "shortcuts.vdf").exists()


def test_a_missing_shortcut_is_reported(play: Any, tmp_path: Path) -> None:
    vdf = play.shortcuts_module()
    assert play.profiles() == []
    folder = account(tmp_path)
    assert refusal(play, play.play_appid, vdf)[0] == 503
    vdf.write_shortcuts(
        str(folder / "shortcuts.vdf"),
        [(0x00, "0", [(0x02, "appid", 7), (0x01, "AppName", "Other")])],
    )
    assert refusal(play, play.play_appid, vdf)[0] == 503


def started(script: str, environment: dict[str, str]) -> subprocess.Popen[bytes]:
    """A child that has exec'd, so its environment is readable in /proc.

    Popen returns as soon as the fork happened: until the child execs, the
    kernel shows no environment for it, and a scan of /proc at that instant
    finds no process for the marker (measured: 379 misses out of 400
    immediate reads). The child reports its exec on its own stdout.
    """
    # The signal rides the child's own stdout instead of a redirected
    # inherited fd: a shell that closes inherited descriptors at startup
    # (Debian dash on the CI runner, measured) would drop the pipe before
    # the redirect and report no ready line at all.
    read_fd, write_fd = os.pipe()
    child = subprocess.Popen(
        ["sh", "-c", f"echo ready; {script}"],
        env=environment,
        stdout=write_fd,
    )
    os.close(write_fd)
    try:
        assert os.read(read_fd, 6) == b"ready\n"
    finally:
        os.close(read_fd)
    return child


def test_the_previous_game_is_ended(play: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    environment = {"SteamAppId": "4242"}
    games = [
        started("exec sleep 60", environment),
        started("trap '' TERM; sleep 60", environment),
    ]
    try:
        pids = {game.pid for game in games}
        assert pids <= set(play.game_pids(4242))
        monkeypatch.setenv("ASTRALEMU_STOP_SECONDS", "0.5")
        play.stop_running(4242)
        for game in games:
            assert game.wait(timeout=10) in (-signal.SIGTERM, -signal.SIGKILL)
    finally:
        for game in games:
            game.kill()
    play.send([games[0].pid], signal.SIGTERM)
    play.stop_running(4242)


def test_switch_session(play: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ASTRALEMU_SESSION_SWITCH", "true")
    play.switch_session()
    monkeypatch.setenv("ASTRALEMU_SESSION_SWITCH", "")
    play.switch_session()
    monkeypatch.setenv("ASTRALEMU_SESSION_SWITCH", "false")
    assert refusal(play, play.switch_session)[0] == 502


@pytest.mark.parametrize("ready,expected", [(False, "session"), (True, "gamescope")])
def test_steam_is_asked_with_the_session_environment(
    play: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    ready: bool,
    expected: str,
) -> None:
    run = tmp_path / "run"
    run.mkdir()
    for kind in ("session", "gamescope"):
        (run / (kind + "-environment")).write_text(f"WHERE={kind}\n", encoding="utf-8")
    if ready:
        (run / "gamescope-ready").touch()
    seen = tmp_path / "seen"
    steam = tmp_path / "steam"
    steam.write_text(f'#!/bin/sh\necho "$WHERE $1" > {seen}\n', encoding="utf-8")
    steam.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    started: list[Any] = []
    popen = subprocess.Popen

    def start(*args: Any, **kwargs: Any) -> Any:
        started.append(popen(*args, **kwargs))
        return started[0]

    monkeypatch.setattr(play.subprocess, "Popen", start)
    play.open_steam(1)
    started[0].wait(timeout=10)
    assert seen.read_text() == f"{expected} steam://rungameid/4328521728\n"


def test_the_steam_hand_off_is_collected(
    play: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    # An uncollected `steam <url>` stays a zombie named "steam": the Steam supervisor
    # (pgrep -x steam) then never starts the client again.
    collected = threading.Event()

    class HandOff:
        def wait(self) -> None:
            collected.set()

    monkeypatch.setattr(play.subprocess, "Popen", lambda *a, **k: HandOff())
    play.open_steam(1)
    assert collected.wait(timeout=10)


def test_play_runs_the_steps_in_order(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    game = rom(tmp_path, "roms/snes/a.sfc")
    steps: list[Any] = []

    def check(*args: Any) -> str:
        steps.append(("check", *args))
        return ""

    monkeypatch.setattr(play, "check_emulator", check)
    monkeypatch.setattr(play, "play_appid", lambda vdf: 9)
    monkeypatch.setattr(play, "switch_session", lambda: steps.append("switch"))
    monkeypatch.setattr(play, "stop_running", lambda a: steps.append(("stop", a)))
    monkeypatch.setattr(play, "open_steam", lambda a: steps.append(("open", a)))
    play.play("snes", "a.sfc")
    assert steps == [("check", "snes", str(game)), "switch", ("stop", 9), ("open", 9)]
    with open(play.REQUEST, encoding="utf-8") as handle:
        assert json.load(handle) == {
            "system": "snes",
            "path": str(game),
            "platform": "snes",
            "name": "a.sfc",
            "emulator": "",
            "retroarch": False,
            "appid": 9,
            "remap": None,
        }


def test_a_retroarch_launch_is_named_in_the_record(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    game = rom(tmp_path, "roms/snes/a.sfc")
    monkeypatch.setattr(
        play,
        "check_emulator",
        lambda *a: f"retroarch.sh -L /cores/snes9x_libretro.so '{game}'",
    )
    monkeypatch.setattr(play, "play_appid", lambda vdf: 9)
    monkeypatch.setattr(play, "switch_session", lambda: None)
    monkeypatch.setattr(play, "stop_running", lambda a: None)
    monkeypatch.setattr(play, "open_steam", lambda a: None)
    play.play("snes", "a.sfc")
    with open(play.REQUEST, encoding="utf-8") as handle:
        record = json.load(handle)
    assert record["retroarch"] is True
    assert record["emulator"] == "snes9x"


def test_the_session_overlay_is_installed_once(play: Any, tmp_path: Path) -> None:
    path = play.retroarch_session()
    assert path == str(Path(play.STATE) / "retroarch-session.cfg")
    text = Path(path).read_text(encoding="utf-8")
    assert 'network_cmd_enable = "true"' in text
    assert 'network_cmd_port = "55355"' in text
    Path(path).write_text("# edited", encoding="utf-8")
    assert play.retroarch_session() == path
    assert Path(path).read_text(encoding="utf-8") == "# edited"


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str) -> None:
        super().__init__("door")
        self.path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect(self.path)


@pytest.fixture
def endpoint(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Any]:
    path = tmp_path / "play.sock"
    path.write_text("stale", encoding="utf-8")
    monkeypatch.setenv("ASTRALEMU_PLAY_SOCKET", str(path))
    server = play.make_server()
    assert path.stat().st_mode & 0o777 == 0o666
    thread = threading.Thread(target=server.serve_forever)
    thread.start()

    def call(body: Any, address: str = "/launch", **headers: str) -> tuple[int, Any]:
        sent = {
            "Host": "box:8081",
            "Origin": "http://box:8081",
            "Content-Type": "application/json",
            **{k.replace("_", "-"): v for k, v in headers.items()},
        }
        connection = UnixConnection(str(path))
        raw = body if isinstance(body, str) else json.dumps(body)
        connection.request("POST", address, raw, sent)
        response = connection.getresponse()
        answer = response.status, json.loads(response.read())
        connection.close()
        return answer

    yield call
    server.shutdown()
    server.server_close()
    thread.join()


GAME = {"platform": "snes", "file": "a.sfc"}


def test_endpoint_starts_the_game(
    play: Any, endpoint: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    started: list[tuple[str, str, str]] = []
    monkeypatch.setattr(play, "play", lambda *a, account: started.append((*a, account)))
    assert endpoint(GAME, X_Astralemu_Account="7") == (202, {"ok": True})
    assert started == [("snes", "a.sfc", "7")]


@pytest.mark.parametrize(
    "status,body,headers",
    [
        (403, GAME, {"Origin": "http://evil"}),
        (403, GAME, {"Origin": ""}),
        (400, GAME, {"Content_Type": "text/plain"}),
        (400, "x" * 5000, {}),
        (400, "not json", {}),
        (400, {"platform": "snes"}, {}),
        (400, [1], {}),
    ],
)
def test_endpoint_refusals(
    endpoint: Any, status: int, body: Any, headers: dict[str, str]
) -> None:
    code, answer = endpoint(body, **headers)
    assert code == status
    assert answer["error"]


def test_endpoint_address_length_and_failures(
    play: Any, endpoint: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert endpoint(GAME, "/other")[0] == 404
    # No body: the endpoint cannot know how much a non-numeric length promises,
    # so it answers and closes without reading. A client still writing that body
    # would get the reset of a half-read request instead of the answer (measured
    # under the full suite's load), which says nothing about the endpoint.
    assert endpoint("", Content_Length="abc")[0] == 400

    def fail(*args: Any, **kwargs: Any) -> None:
        raise OSError("disk")

    monkeypatch.setattr(play, "play", fail)
    assert endpoint(GAME) == (
        500,
        {"error": "the streaming box failed to start the game"},
    )


def test_endpoint_runs_a_menu_command_and_takes_a_picture(
    play: Any, endpoint: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[tuple[Any, ...]] = []

    def call(function: str, *args: Any) -> dict[str, bool]:
        asked.append((function, *args[-2:]))
        return {"ok": True}

    monkeypatch.setattr(play, "menu_call", call)
    monkeypatch.setattr(play, "load_tool", lambda name: name)
    body = {"action": "load_state", "state_id": 4}
    assert endpoint(body, "/menu") == (200, {"ok": True})
    png = "p" * 70000
    assert endpoint(png, "/screenshot", Content_Type="image/png") == (200, {"ok": True})
    assert asked == [("act", "load_state", 4), ("screenshot", png.encode())]
    assert endpoint("x", "/screenshot")[0] == 400
    monkeypatch.setenv("ASTRALEMU_SCREENSHOT_BYTES", "10")
    assert endpoint("p" * 100, "/screenshot", Content_Type="image/png")[0] == 400


def test_a_menu_call_reaches_the_menu_on_the_running_game(play: Any) -> None:
    with pytest.raises(play.PlayError):
        play.menu_call("screenshot", b"")


def test_a_first_start_has_no_socket_to_replace(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "new.sock"
    monkeypatch.setenv("ASTRALEMU_PLAY_SOCKET", str(path))
    monkeypatch.setenv("ASTRALEMU_PLAY_SOCKET_MODE", "600")
    with play.make_server():
        assert path.stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize(
    "width,height",
    [
        (True, 800),
        (1500, False),
        (319, 800),
        (1500, 199),
        (7681, 800),
        ("1500", 800),
        (1500.0, 800),
        (None, 800),
    ],
)
def test_a_display_size_the_box_cannot_take_is_refused(
    play: Any, width: Any, height: Any
) -> None:
    assert refusal(play, play.display_size, width, height) == (
        400,
        "invalid display size",
    )


def test_a_display_size_inside_the_limits_is_kept(
    play: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert play.display_size(1500, 800) == (1500, 800)
    monkeypatch.setenv("ASTRALEMU_DISPLAY_MAX", "1000")
    assert refusal(play, play.display_size, 1500, 800)[0] == 400


def test_the_session_file_adds_the_compositor_variables(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KEPT", "yes")
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    assert "WAYLAND_DISPLAY" not in play.session_environment()
    run = tmp_path / "run"
    run.mkdir()
    (run / "session-environment").write_text(
        "WAYLAND_DISPLAY=wayland-0\nKEPT=no\n\nnot a pair\n=orphan\n", encoding="utf-8"
    )
    values = play.session_environment()
    assert values["WAYLAND_DISPLAY"] == "wayland-0"
    assert values["KEPT"] == "no"
    assert "" not in values


def display_script(tmp_path: Path, body: str) -> Path:
    script = tmp_path / "set-display-mode"
    script.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    script.chmod(0o755)
    return script


def test_the_display_is_set_by_the_image_script_in_the_compositor_session(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = tmp_path / "run"
    run.mkdir()
    (run / "session-environment").write_text(
        "WAYLAND_DISPLAY=wayland-0\n", encoding="utf-8"
    )
    seen = tmp_path / "seen"
    script = display_script(tmp_path, f'echo "$WAYLAND_DISPLAY $*" > {seen}\n')
    monkeypatch.setenv("ASTRALEMU_DISPLAY_MODE", str(script))
    play.set_display(1500, 800)
    assert seen.read_text(encoding="utf-8") == "wayland-0 1500 800 60\n"
    monkeypatch.setenv("ASTRALEMU_DISPLAY_REFRESH", "120")
    play.set_display(1900, 912)
    assert seen.read_text(encoding="utf-8") == "wayland-0 1900 912 120\n"


@pytest.mark.parametrize("kind", ["fails", "missing", "hangs"])
def test_a_display_that_cannot_change_is_reported(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    if kind == "missing":
        command = str(tmp_path / "absent")
    else:
        command = str(
            display_script(tmp_path, "exit 1\n" if kind == "fails" else "sleep 5\n")
        )
    monkeypatch.setenv("ASTRALEMU_DISPLAY_MODE", command)
    monkeypatch.setenv("ASTRALEMU_DISPLAY_SECONDS", "0.2")
    assert refusal(play, play.set_display, 1500, 800) == (
        502,
        "the streaming box could not change its display",
    )


def test_endpoint_sets_the_display(
    play: Any, endpoint: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    set_to: list[tuple[int, int]] = []
    monkeypatch.setattr(play, "set_display", lambda *a: set_to.append(a))
    assert endpoint({"width": 1500, "height": 800}, "/display") == (202, {"ok": True})
    assert set_to == [(1500, 800)]
    assert endpoint({"width": 1500}, "/display")[0] == 400
    assert endpoint({"width": 10, "height": 800}, "/display")[0] == 400
    assert (
        endpoint({"width": 1500, "height": 800}, "/display", Origin="http://evil")[0]
        == 403
    )
    assert set_to == [(1500, 800)]


def test_serve_runs_until_stopped(play: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    served: list[str] = []

    class Fake:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *args: object) -> None:
            served.append("closed")

        def serve_forever(self) -> None:
            served.append("served")

    monkeypatch.setattr(play, "make_server", Fake)
    assert play.main(["--serve"]) == 0
    assert served == ["served", "closed"]


def test_the_shortcut_starts_the_requested_game(
    play: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert play.main([]) == 1
    Path(play.STATE).mkdir(parents=True)
    Path(play.REQUEST).write_text(
        json.dumps({"system": "snes", "path": "/r/a b.sfc"}), encoding="utf-8"
    )
    executed: list[Any] = []
    monkeypatch.setattr(play.os, "execv", lambda *a: executed.append(a))
    play.main([])
    launcher = str(BINARIES / "astralemu-launch")
    assert executed == [(launcher, [launcher, "snes", "/r/a b.sfc"])]
    assert "ASTRALEMU_REMAP_CONFIG" not in os.environ
    Path(play.REQUEST).write_text(
        json.dumps({"system": "snes", "path": "/r/a", "remap": "/s/retroarch.cfg"}),
        encoding="utf-8",
    )
    monkeypatch.setenv("ASTRALEMU_REMAP_CONFIG", "stale")
    play.main([])
    assert os.environ["ASTRALEMU_REMAP_CONFIG"] == "/s/retroarch.cfg"


def test_the_script_exits_with_the_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "argv", [str(PLAY)])
    with pytest.raises(SystemExit) as caught:
        runpy.run_path(str(PLAY), run_name="__main__")
    assert caught.value.code == 1
