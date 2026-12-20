"""Tests for astralemu-remap and the endpoints that carry it."""

import http.client
import importlib.machinery
import importlib.util
import json
import socket
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"


def load(name: str) -> Any:
    module_name = name.replace("-", "_")
    loader = importlib.machinery.SourceFileLoader(module_name, str(BINARIES / name))
    spec = importlib.util.spec_from_loader(module_name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


@pytest.fixture
def remap(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.delenv("ASTRALEMU_CONTROLLERS_DIR", raising=False)
    return load("astralemu-remap")


def retroarch(tmp_path: Path, corename: str = "Snes9x") -> Path:
    folder = tmp_path / "retroarch"
    (folder / "info").mkdir(parents=True)
    (folder / "info/snes9x_libretro.info").write_text(
        f'corename = "{corename}"\n', encoding="utf-8"
    )
    return folder


def mapping(**buttons: str) -> dict[str, Any]:
    return {"buttons": buttons, "axes": {}}


def test_every_default_mapping_compiles_whole(remap: Any) -> None:
    platforms = remap.list_profiles()
    assert "snes" in platforms
    for platform in platforms:
        found = remap.profile(platform)
        pad, keys = remap.targets(found["default_mapping"], (platform,))
        assert not keys
        sources = {
            remap.BROWSER_PAD[int(key)] for key in found["default_mapping"]["buttons"]
        }
        assert {s for s, t in pad.items() if t is not None} == sources


def test_profile_of_an_unknown_platform(remap: Any) -> None:
    assert remap.profile("nothing") is None
    assert remap.profile("../x") is None


def test_save_load_delete(remap: Any, tmp_path: Path) -> None:
    state = str(tmp_path)
    assert remap.load(state, "7", "snes9x") is None
    stored = remap.save(state, "7", "snes9x", {"buttons": {"gp:0": "A"}})
    assert stored == mapping(**{"gp:0": "A"})
    assert remap.load(state, "7", "snes9x") == stored
    assert remap.load(state, "8", "snes9x") is None
    remap.delete(state, "7", "snes9x")
    remap.delete(state, "7", "snes9x")
    assert remap.load(state, "7", "snes9x") is None


@pytest.mark.parametrize(
    "body",
    [
        [],
        {"buttons": []},
        {"buttons": {str(n): "A" for n in range(65)}},
        {"buttons": {"x y": "A"}},
        {"buttons": {"0": 1}},
        {"axes": {"0": 'A"\nx = "1'}},
    ],
)
def test_invalid_mappings_are_refused(remap: Any, tmp_path: Path, body: Any) -> None:
    with pytest.raises(ValueError, match="invalid mapping"):
        remap.save(str(tmp_path), "7", "snes9x", body)


@pytest.mark.parametrize(("account", "core"), [("", "a"), ("../1", "a"), ("1", "..")])
def test_account_and_core_never_leave_the_folder(
    remap: Any, account: str, core: str
) -> None:
    with pytest.raises(ValueError, match="invalid account or core"):
        remap.mapping_path("/state", account, core)


def test_targets(remap: Any) -> None:
    pad, keys = remap.targets(
        mapping(
            **{
                "gp:0": "A",
                "1": "B",
                "gp:40": "X",
                "kb:KeyQ": "X",
                "kb:Digit1": "START",
                "kb:ArrowUp": "UP",
                "kb:F13": "Y",
                "gp:2": "NOTHING",
            }
        ),
        ("unknown", "snes"),
    )
    assert pad["B"] == "A"
    assert pad["A"] == "B"
    assert pad["Y"] is None
    assert keys == {"q": "X", "num1": "START", "up": "UP"}


def test_keys_alone_leave_the_gamepad(remap: Any) -> None:
    assert remap.targets(mapping(**{"kb:KeyA": "A"}), ("nothing",)) == (
        {},
        {"a": "A"},
    )


def test_prepare_leaves_the_owner_files_alone(remap: Any, tmp_path: Path) -> None:
    folder = retroarch(tmp_path)
    owner = folder / "config/remaps/Snes9x/Snes9x.rmp"
    owner.parent.mkdir(parents=True)
    text = 'input_player1_btn_a = "3"\ninput_libretro_device_p1 = "1"\n'
    owner.write_text(text, encoding="utf-8")
    state = str(tmp_path / "state")
    remap.save(state, "7", "snes9x", mapping(**{"gp:0": "A", "kb:KeyZ": "B"}))
    config = remap.prepare(state, str(folder), "7", "snes9x", ("snes",))
    session = Path(state) / "remap-session"
    assert config == str(session / "retroarch.cfg")
    written = Path(config).read_text(encoding="utf-8")
    assert f'input_remapping_directory = "{session / "remaps"}"' in written
    assert 'input_player1_b = "z"' in written
    generated = (session / "remaps/Snes9x/Snes9x.rmp").read_text(encoding="utf-8")
    assert 'input_player1_btn_b = "8"' in generated
    assert 'input_player1_btn_a = "-1"' in generated
    assert 'input_libretro_device_p1 = "1"' in generated
    assert owner.read_text(encoding="utf-8") == text


def test_prepare_follows_the_retroarch_settings(remap: Any, tmp_path: Path) -> None:
    folder = retroarch(tmp_path)
    (folder / "retroarch.cfg").write_text(
        f'libretro_info_path = "{folder / "info"}"\n'
        f'input_remapping_directory = "{tmp_path / "none"}"\n',
        encoding="utf-8",
    )
    state = str(tmp_path / "state")
    remap.save(state, "7", "snes9x", mapping(**{"gp:0": "A"}))
    assert remap.prepare(state, str(folder), "7", "snes9x", ("snes",))
    assert (Path(state) / "remap-session/remaps/Snes9x/Snes9x.rmp").is_file()


def test_prepare_without_something_to_apply(remap: Any, tmp_path: Path) -> None:
    folder = str(retroarch(tmp_path, corename="../up"))
    state = str(tmp_path / "state")
    assert remap.prepare(state, folder, "7", "snes9x", ("snes",)) is None
    remap.save(state, "7", "snes9x", mapping(**{"gp:0": "NOTHING"}))
    assert remap.prepare(state, folder, "7", "snes9x", ("snes",)) is None
    remap.save(state, "7", "snes9x", mapping(**{"gp:0": "A"}))
    assert remap.prepare(state, folder, "7", "snes9x", ("snes",)) is None


@pytest.fixture
def server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    play = load("astralemu-play")
    monkeypatch.setattr(play, "STATE", str(tmp_path / "state"))
    monkeypatch.setenv("ASTRALEMU_PLAY_SOCKET", str(tmp_path / "play.sock"))
    with play.make_server() as running:
        thread = threading.Thread(target=running.serve_forever)
        thread.start()
        yield play, str(tmp_path / "play.sock")
        running.shutdown()
        thread.join()


def call(
    path: str,
    method: str,
    address: str,
    body: str | None = None,
    **headers: str,
) -> tuple[int, Any]:
    connection = http.client.HTTPConnection("door")
    connection.sock = socket.socket(socket.AF_UNIX)
    connection.sock.connect(path)
    sent = {
        "Host": "door",
        "Origin": "http://door",
        "Content-Type": "application/json",
        "X-Astralemu-Account": "7",
    }
    sent.update({k.replace("_", "-"): v for k, v in headers.items()})
    connection.request(method, address, body, sent)
    reply = connection.getresponse()
    result = reply.status, json.loads(reply.read())
    connection.close()
    return result


SETTINGS = "/retroarch/settings/snes9x/button-mapping"


def test_the_fork_endpoints(server: Any) -> None:
    _, path = server
    status, platforms = call(path, "GET", "/retroarch/controllers")
    assert status == 200
    assert "psx" in platforms
    assert call(path, "GET", "/retroarch/controllers/psx")[1]["name"]
    assert call(path, "GET", "/retroarch/controllers/none")[0] == 404
    assert call(path, "GET", "/retroarch/controllers/a/b")[0] == 404
    assert call(path, "GET", "/retroarch/other")[0] == 404
    assert call(path, "GET", SETTINGS) == (200, None)
    body = json.dumps(mapping(**{"gp:0": "A"}))
    assert call(path, "PUT", SETTINGS, body) == (200, json.loads(body))
    assert call(path, "GET", SETTINGS) == (200, json.loads(body))
    assert call(path, "GET", SETTINGS, X_Astralemu_Account="8") == (200, None)
    assert call(path, "DELETE", SETTINGS)[1]["status"] == "ok"
    assert call(path, "GET", SETTINGS) == (200, None)


def test_the_fork_endpoints_refusals(server: Any, monkeypatch: Any) -> None:
    play, path = server
    assert call(path, "DELETE", SETTINGS, Origin="http://else")[0] == 403
    assert call(path, "PUT", SETTINGS, "{}", Content_Type="text/plain")[0] == 400
    assert call(path, "PUT", SETTINGS, "x" * 5000)[0] == 400
    assert call(path, "PUT", SETTINGS, "{")[0] == 400
    assert call(path, "PUT", SETTINGS, "[]")[0] == 400
    assert call(path, "GET", SETTINGS, X_Astralemu_Account="")[0] == 400

    def broken(*_: Any) -> None:
        raise OSError("disk")

    monkeypatch.setattr(play, "load_tool", broken)
    assert call(path, "GET", SETTINGS)[0] == 500


def test_the_session_config_of_a_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    play = load("astralemu-play")
    state = str(tmp_path / "state")
    monkeypatch.setattr(play, "STATE", state)
    monkeypatch.setenv("ASTRALEMU_RETROARCH_DIR", str(retroarch(tmp_path)))
    assert play.remap_config("", "snes9x", ("snes",)) is None
    assert play.remap_config("7", "snes9x", ("snes",)) is None
    load("astralemu-remap").save(state, "7", "snes9x", mapping(**{"gp:0": "A"}))
    assert play.remap_config("7", "snes9x", ("snes",)).endswith("retroarch.cfg")
    assert play.remap_config("x", "snes9x", ("snes",)) is None
    assert "button mapping skipped" in capsys.readouterr().err
