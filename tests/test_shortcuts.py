"""Tests for the astralemu-shortcuts helper script."""

import importlib.machinery
import importlib.util
import io
import json
import runpy
import subprocess
import sys
import types
import zlib
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
SHORTCUTS = ROOT / "docker/steam/rootfs/usr/local/bin/astralemu-shortcuts"


@pytest.fixture(scope="module")
def shortcuts() -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_shortcuts", str(SHORTCUTS))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    loader.exec_module(module)
    return module


def shortcut_fields(
    app_name: str, appid: Any, options: str
) -> list[tuple[int, str, Any]]:
    fields: list[tuple[int, str, Any]] = [(0x01, "AppName", app_name)]
    if appid is not None:
        fields.append((0x02, "appid", appid))
    fields.extend(
        [
            (0x01, "Exe", '"/usr/bin/astralemu-launch"'),
            (0x01, "LaunchOptions", options),
            (0x07, "LastPlayTime", 0),
            (0x01, "icon", "abc"),
        ]
    )
    return fields


def configure(
    module: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, pgrep: int = 1
) -> None:
    monkeypatch.setattr(module, "HOME", str(tmp_path), raising=False)
    monkeypatch.setattr(module, "STEAM", str(tmp_path / "Steam"), raising=False)
    monkeypatch.setattr(module, "ROMS", str(tmp_path / "roms"), raising=False)
    monkeypatch.setattr(module, "CACHE", str(tmp_path / "cache.json"), raising=False)
    monkeypatch.setattr(module, "LAUNCHER", "/usr/bin/astralemu-launch", raising=False)
    monkeypatch.setattr(
        module.subprocess,
        "run",
        lambda *args, **kwargs: types.SimpleNamespace(returncode=pgrep),
    )
    monkeypatch.delenv("ASTRALEMU_MAP", raising=False)


def write_rules(module: Any, tmp_path: Path, systems: list) -> None:
    conf = tmp_path / ".local/share/astralemu/emulators.local.conf"
    conf.parent.mkdir(parents=True, exist_ok=True)
    conf.write_text(
        "".join(f"{system}\t/usr/bin/launch\n" for system in systems),
        encoding="utf-8",
    )


def write_cache(module: Any, tmp_path: Path, systems: list) -> None:
    cache = tmp_path / "cache.json"
    cache.write_text(
        json.dumps([{"id": system} for system in systems]), encoding="utf-8"
    )


def write_profile(module: Any, path: Path, root: list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    module.write_shortcuts(str(path), root)


def test_shortcuts_round_trip(shortcuts: Any, tmp_path: Path) -> None:
    root = [
        (
            0x00,
            "0",
            [
                (0x01, "AppName", "Game - Retro Library"),
                (0x02, "appid", 42),
                (0x07, "LastPlayTime", 2**40),
            ],
        ),
        (0x01, "note", "text"),
        (0x02, "count", 7),
        (0x07, "big", 2**41),
    ]
    path = tmp_path / "shortcuts.vdf"
    shortcuts.write_shortcuts(str(path), root)
    data, parsed = shortcuts.read_shortcuts(str(path))
    assert parsed == root
    assert data == b"\x00shortcuts\x00" + shortcuts.write_map(root) + b"\x08"


def test_write_map_keeps_an_unknown_field_type_byte(shortcuts: Any) -> None:
    assert shortcuts.write_map([(0x03, "raw", "")]) == b"\x03raw\x00\x08"


def test_read_shortcuts_rejects_a_foreign_file(shortcuts: Any, tmp_path: Path) -> None:
    path = tmp_path / "foreign.vdf"
    path.write_bytes(b"not a shortcuts file")
    with pytest.raises(shortcuts.VdfError):
        shortcuts.read_shortcuts(str(path))


def test_parse_map_rejects_a_truncated_map(shortcuts: Any, tmp_path: Path) -> None:
    path = tmp_path / "truncated.vdf"
    path.write_bytes(b"\x00shortcuts\x00")
    with pytest.raises(shortcuts.VdfError):
        shortcuts.read_shortcuts(str(path))


def test_parse_map_rejects_an_unknown_field_type(
    shortcuts: Any, tmp_path: Path
) -> None:
    path = tmp_path / "unknown.vdf"
    path.write_bytes(b"\x00shortcuts\x00\x03name\x00\x08")
    with pytest.raises(shortcuts.VdfError):
        shortcuts.read_shortcuts(str(path))


def test_read_shortcuts_rejects_trailing_bytes(shortcuts: Any, tmp_path: Path) -> None:
    path = tmp_path / "trailing.vdf"
    path.write_bytes(b"\x00shortcuts\x00\x08\x08\x08")
    with pytest.raises(shortcuts.VdfError):
        shortcuts.read_shortcuts(str(path))


def test_read_shortcuts_rejects_a_missing_terminator(
    shortcuts: Any, tmp_path: Path
) -> None:
    path = tmp_path / "terminator.vdf"
    path.write_bytes(b"\x00shortcuts\x00\x08\x00")
    with pytest.raises(shortcuts.VdfError):
        shortcuts.read_shortcuts(str(path))


def test_known_systems_reads_the_cache(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache.json"
    cache.write_text(json.dumps([{"id": "switch"}, {"id": "ps2"}]), encoding="utf-8")
    monkeypatch.setattr(shortcuts, "CACHE", str(cache))
    assert shortcuts.known_systems() == {"switch", "ps2"}


def test_known_systems_tolerates_a_missing_cache(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(shortcuts, "CACHE", str(tmp_path / "missing.json"))
    assert shortcuts.known_systems() == set()


def test_known_systems_tolerates_broken_json(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache = tmp_path / "cache.json"
    cache.write_text("{", encoding="utf-8")
    monkeypatch.setattr(shortcuts, "CACHE", str(cache))
    assert shortcuts.known_systems() == set()


def test_rules_systems_reads_every_conf_file(
    shortcuts: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = "/home/test"
    local = home + "/.local/share/astralemu/emulators.local.conf"
    global_conf = home + "/.local/share/astralemu/emulators.conf"
    etc = "/etc/astralemu/emulators.conf"
    files = {
        local: "# comment\nnotab line\nswitch\t\nps2\t/core\n",
        global_conf: "snes\t/core\n",
        etc: "gba\t/core\n",
    }
    monkeypatch.setattr(shortcuts, "HOME", home, raising=False)
    monkeypatch.setattr(
        shortcuts,
        "open",
        lambda path, *args, **kwargs: io.StringIO(files[path]),
        raising=False,
    )
    assert shortcuts.rules_systems() == {"switch", "ps2", "snes", "gba"}


def test_rules_systems_tolerates_missing_files(
    shortcuts: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    def missing(path: str, *args: Any, **kwargs: Any) -> Any:
        raise FileNotFoundError(path)

    monkeypatch.setattr(shortcuts, "open", missing, raising=False)
    assert shortcuts.rules_systems() == set()


def test_game_files_filters_hidden_files_and_metadata(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(shortcuts, "ROMS", str(tmp_path))
    system = tmp_path / "switch"
    (system / "sub").mkdir(parents=True)
    (system / ".gitkeep").write_text("", encoding="utf-8")
    (system / ".hidden_dir").mkdir()
    (system / ".hidden_dir" / "hidden.nsp").write_text("", encoding="utf-8")
    (system / "metadata.txt").write_text("", encoding="utf-8")
    (system / "Game.nsp").write_text("", encoding="utf-8")
    (system / "sub" / "Other.nsp").write_text("", encoding="utf-8")
    assert sorted(shortcuts.game_files("switch")) == [
        str(system / "Game.nsp"),
        str(system / "sub" / "Other.nsp"),
    ]


def test_shortcut_id_is_stable_with_the_high_bit_set(shortcuts: Any) -> None:
    value = shortcuts.shortcut_id("/usr/bin/astralemu-launch", "Game - Retro Library")
    assert (
        value
        == zlib.crc32(b"/usr/bin/astralemu-launchGame - Retro Library") | 0x80000000
    )
    assert value & 0x80000000


def test_write_map_file_writes_app_ids(shortcuts: Any, tmp_path: Path) -> None:
    good = tmp_path / "good.vdf"
    root = [
        (
            0x00,
            "0",
            shortcut_fields("Game - Retro Library", 42, "switch '/roms/Game.nsp'"),
        ),
        (
            0x00,
            "1",
            shortcut_fields("No Id - Retro Library", None, "switch '/roms/No Id.nsp'"),
        ),
        (0x00, "2", shortcut_fields("No Rule - Retro Library", 7, "not a rule")),
    ]
    shortcuts.write_shortcuts(str(good), root)
    bad = tmp_path / "bad.vdf"
    bad.write_bytes(b"junk")
    missing = tmp_path / "missing.vdf"
    out = tmp_path / "map.json"
    shortcuts.write_map_file([str(missing), str(bad), str(good)], str(out))
    mapping = json.loads(out.read_text(encoding="utf-8"))
    assert mapping == {"switch/Game.nsp": 42, "Game.nsp": 42}


def test_write_map_file_leaves_no_file_without_entries(
    shortcuts: Any, tmp_path: Path
) -> None:
    empty = tmp_path / "empty.vdf"
    shortcuts.write_shortcuts(str(empty), [])
    out = tmp_path / "map.json"
    shortcuts.write_map_file([str(empty)], str(out))
    assert not out.exists()


def test_main_adds_shortcuts_and_map(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(
        shortcuts, tmp_path, ["ps2", "switch", "emulators", ".hidden", "plainfile"]
    )
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Old.nsp").write_text("", encoding="utf-8")
    (roms / "switch" / "New.nsp").write_text("", encoding="utf-8")
    (roms / "ps2").mkdir()
    (roms / "ps2" / "Known.iso").write_text("", encoding="utf-8")
    (roms / "snes").mkdir()
    (roms / "emulators").mkdir()
    (roms / ".hidden").mkdir()
    (roms / "plainfile").write_text("", encoding="utf-8")
    profile = tmp_path / "Steam" / "userdata" / "1" / "config" / "shortcuts.vdf"
    template = shortcut_fields("Old - Retro Library", 11, "switch '/roms/Old.nsp'")
    write_profile(shortcuts, profile, [(0x00, "0", template)])
    original = profile.read_bytes()
    map_path = tmp_path / "map.json"
    monkeypatch.setenv("ASTRALEMU_MAP", str(map_path))

    assert shortcuts.main([]) == 0

    _data, root = shortcuts.read_shortcuts(str(profile))
    assert len(root) == 2
    added = {field[1]: field[2] for field in root[1][2]}
    assert added["AppName"] == "New - Retro Library"
    assert added["Exe"] == '"/usr/bin/astralemu-launch"'
    assert added["LaunchOptions"] == "switch '%s'" % (roms / "switch" / "New.nsp")
    assert added["LastPlayTime"] == 0
    assert added["icon"] == "abc"
    assert added["appid"] == shortcuts.shortcut_id(
        "/usr/bin/astralemu-launch", "New - Retro Library"
    )
    backup = Path(str(profile) + ".before-astralemu")
    assert backup.read_bytes() == original
    mapping = json.loads(map_path.read_text(encoding="utf-8"))
    assert mapping["switch/Old.nsp"] == 11
    assert mapping["switch/New.nsp"] == added["appid"]
    assert mapping["New.nsp"] == added["appid"]
    assert "1 shortcuts added" in capsys.readouterr().out

    (roms / "switch" / "Later.nsp").write_text("", encoding="utf-8")
    assert shortcuts.main([]) == 0
    _data, root = shortcuts.read_shortcuts(str(profile))
    assert len(root) == 3
    assert backup.read_bytes() == original


def test_main_refuses_while_steam_runs(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path, pgrep=0)
    assert shortcuts.main([]) == 0
    assert "Steam is running" in capsys.readouterr().err


def test_main_reports_a_missing_profile(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    assert shortcuts.main([]) == 0
    assert "no Steam profile yet" in capsys.readouterr().err


def test_main_stops_when_the_library_cache_is_missing(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_rules(shortcuts, tmp_path, ["switch"])
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Game.nsp").write_text("", encoding="utf-8")
    write_profile(shortcuts, tmp_path / "Steam/userdata/1/config/shortcuts.vdf", [])
    assert shortcuts.main([]) == 0


def test_main_stops_when_the_roms_directory_is_absent(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["switch"])
    write_profile(shortcuts, tmp_path / "Steam/userdata/1/config/shortcuts.vdf", [])
    assert shortcuts.main([]) == 0


def test_main_stops_when_no_system_matches_the_rules(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["ps2"])
    (tmp_path / "roms" / "ps2").mkdir(parents=True)
    (tmp_path / "roms" / "ps2" / "Known.iso").write_text("", encoding="utf-8")
    write_profile(shortcuts, tmp_path / "Steam/userdata/1/config/shortcuts.vdf", [])
    assert shortcuts.main([]) == 0


def test_main_skips_a_profile_without_a_template(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["switch"])
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Game.nsp").write_text("", encoding="utf-8")
    profile = tmp_path / "Steam/userdata/1/config/shortcuts.vdf"
    write_profile(shortcuts, profile, [])
    original = profile.read_bytes()
    assert shortcuts.main([]) == 0
    assert profile.read_bytes() == original


def test_main_leaves_a_profile_that_does_not_round_trip(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["switch"])
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Game.nsp").write_text("", encoding="utf-8")
    profile = tmp_path / "Steam/userdata/1/config/shortcuts.vdf"
    write_profile(shortcuts, profile, [])
    monkeypatch.setattr(shortcuts, "write_map", lambda fields: b"not canonical")
    assert shortcuts.main([]) == 0
    assert "does not round-trip" in capsys.readouterr().err


def test_main_skips_unreadable_profiles(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["switch"])
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Game.nsp").write_text("", encoding="utf-8")
    valid = tmp_path / "Steam/userdata/1/config/shortcuts.vdf"
    template = shortcut_fields("Old - Retro Library", 11, "switch '/roms/Old.nsp'")
    write_profile(shortcuts, valid, [(0x00, "0", template)])
    second = tmp_path / "Steam/userdata/2/config/shortcuts.vdf"
    complete = shortcut_fields("Game - Retro Library", 5, "switch '/roms/Game.nsp'")
    write_profile(shortcuts, second, [(0x00, "0", complete)])
    bad = tmp_path / "bad.vdf"
    bad.write_bytes(b"junk")
    missing = tmp_path / "missing.vdf"
    monkeypatch.setattr(
        shortcuts.glob,
        "glob",
        lambda pattern: [str(missing), str(bad), str(valid), str(second)],
    )
    monkeypatch.setenv("ASTRALEMU_MAP", str(tmp_path / "map.json"))
    assert shortcuts.main([]) == 0
    err = capsys.readouterr().err
    assert "left alone" in err
    assert "unreadable for the map" in err


def test_main_warns_when_the_map_cannot_be_written(
    shortcuts: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    write_cache(shortcuts, tmp_path, ["ps2"])
    write_rules(shortcuts, tmp_path, ["switch"])
    roms = tmp_path / "roms"
    (roms / "switch").mkdir(parents=True)
    (roms / "switch" / "Game.nsp").write_text("", encoding="utf-8")
    profile = tmp_path / "Steam/userdata/1/config/shortcuts.vdf"
    template = shortcut_fields("Old - Retro Library", 11, "switch '/roms/Old.nsp'")
    write_profile(shortcuts, profile, [(0x00, "0", template)])
    blocker = tmp_path / "blocker"
    blocker.write_text("", encoding="utf-8")
    monkeypatch.setenv("ASTRALEMU_MAP", str(blocker / "map.json"))
    assert shortcuts.main([]) == 0
    assert "map not written" in capsys.readouterr().err


def test_script_entrypoint_runs_main(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(
        subprocess, "run", lambda *args, **kwargs: types.SimpleNamespace(returncode=1)
    )
    with pytest.raises(SystemExit) as excinfo:
        runpy.run_path(str(SHORTCUTS), run_name="__main__")
    assert excinfo.value.code == 0
    assert "no Steam profile yet" in capsys.readouterr().err


def test_map_only_refreshes_the_map_while_steam_runs(
    shortcuts: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """--map-only must not touch the shortcut file, so it works with Steam up."""
    configure(shortcuts, monkeypatch, tmp_path, pgrep=0)
    write_profile(
        shortcuts,
        tmp_path / "Steam/userdata/1/config/shortcuts.vdf",
        [
            (
                0x00,
                "0",
                shortcut_fields("A - Retro Library", 4000000001, "switch2 '/g/a.nup'"),
            )
        ],
    )
    target = tmp_path / "map.json"
    monkeypatch.setenv("ASTRALEMU_MAP", str(target))
    before = (tmp_path / "Steam/userdata/1/config/shortcuts.vdf").read_bytes()

    assert shortcuts.main(["--map-only"]) == 0

    assert json.loads(target.read_text(encoding="utf-8")) == {
        "switch2/a.nup": 4000000001,
        "a.nup": 4000000001,
    }
    assert (tmp_path / "Steam/userdata/1/config/shortcuts.vdf").read_bytes() == before


def test_map_only_reports_an_unwritable_map(
    shortcuts: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A map that cannot be written is an error the caller can see, never a silent pass."""
    configure(shortcuts, monkeypatch, tmp_path)
    write_profile(
        shortcuts,
        tmp_path / "Steam/userdata/1/config/shortcuts.vdf",
        [(0x00, "0", shortcut_fields("A", 1, "switch2 '/g/a.nup'"))],
    )
    blocker = tmp_path / "blocker"
    blocker.write_text("not a directory", encoding="utf-8")
    monkeypatch.setenv("ASTRALEMU_MAP", str(blocker / "map.json"))

    assert shortcuts.main(["--map-only"]) == 1


def test_windows_games_get_a_shortcut_each(
    shortcuts: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure(shortcuts, monkeypatch, tmp_path)
    monkeypatch.setenv("ROMM_ROMS_DIR", str(tmp_path / "romm"))
    write_rules(shortcuts, tmp_path, ["win"])
    assert shortcuts.windows_games() == []
    win = tmp_path / "romm/win"
    (win / "Folder").mkdir(parents=True)
    for name in ("Game.zip", "Solo.exe", "notes.txt", ".hidden.zip"):
        (win / name).write_text("", encoding="utf-8")
    profile = tmp_path / "Steam/userdata/1/config/shortcuts.vdf"
    write_profile(
        shortcuts, profile, [(0x00, "0", shortcut_fields("Old", 11, "x '/y'"))]
    )

    assert shortcuts.main([]) == 0

    _data, root = shortcuts.read_shortcuts(str(profile))
    added = [{f[1]: f[2] for f in entry}["LaunchOptions"] for _, _, entry in root[1:]]
    assert added == [
        "win '%s'" % (win / name) for name in ("Folder", "Game.zip", "Solo.exe")
    ]
