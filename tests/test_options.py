"""The settings writer: an account's options reach the engines' own files.

Every writer here reproduces a file shape measured on the deployed box (the
live configurations and EmuDeck's own writes): the sections, the quoted
integers of the retroarch cfg, the key\\default companions of the yuzu-family
qt-config.
"""

import importlib.machinery
import importlib.util
import json
import runpy
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
OPTIONS = BINARIES / "astralemu-options"
MAP = ROOT / "docker/steam/rootfs/etc/astralemu/settings-map.conf"


def load() -> Any:
    loader = importlib.machinery.SourceFileLoader("astralemu_options", str(OPTIONS))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


@pytest.fixture
def writer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    module = load()
    monkeypatch.setattr(module, "HOME", str(tmp_path))
    state = tmp_path / ".local/share/astralemu"
    monkeypatch.setattr(module, "STATE", str(state))
    monkeypatch.setattr(module, "LOCAL_MAP", str(tmp_path / "settings-map.local.conf"))
    monkeypatch.setattr(module, "SYSTEM_MAP", str(MAP))
    return module


def account(writer: Any, document: Any, name: str = "42") -> None:
    folder = Path(writer.STATE) / "settings"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (name + ".json")).write_text(json.dumps(document), encoding="utf-8")


def engine_file(tmp_path: Path, relative: str, text: str) -> Path:
    path = tmp_path / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def read(tmp_path: Path, relative: str) -> str:
    return (tmp_path / relative).read_text(encoding="utf-8")


def run(writer: Any, *argv: str) -> int:
    return writer.main(list(argv))


RETROARCH = ".var/app/org.libretro.RetroArch/config/retroarch/retroarch.cfg"


def test_the_shipped_map_stays_within_its_measurements(writer: Any) -> None:
    rows = writer.rows()
    assert rows, "the map names no row"
    engines: dict[str, set[str]] = {}
    for row in rows:
        assert row["file"].startswith("{home}/"), row
        assert row["values"] or row["encoding"] in ("ini", "toml", "qtconf"), row
        engines.setdefault(row["engine"], set()).add(row["option"])
    # The documented gaps are gaps in the data too: nothing was invented.
    assert "resolution" not in engines.get("retroarch", set())
    assert "resolution" not in engines.get("melonds", set())
    assert "resolution" not in engines.get("cemu", set())
    assert "duckstation" not in engines
    assert "mgba" not in engines
    assert "aspect" not in engines.get("ryujinx", set())
    assert "aspect" not in engines.get("azahar", set())
    # and a per-engine option applies to the engine only.
    assert engines["retroarch"] == {"language", "aspect", "rotation"}
    assert engines["ryujinx"] == {"resolution", "language"}


def test_a_quoted_cfg_value_is_replaced_and_appended(
    writer: Any, tmp_path: Path
) -> None:
    engine_file(
        tmp_path,
        RETROARCH,
        'user_language = "0"\nvideo_rotation = "0"\n',
    )
    document = {"emulators": {"retroarch": {"language": "fr", "rotation": 1}}}
    account(writer, document)
    assert run(writer, "42", "retroarch") == 0
    text = read(tmp_path, RETROARCH)
    assert 'user_language = "2"' in text
    assert 'video_rotation = "1"' in text
    # An absent key is appended: the last assignment wins for RetroArch.
    engine_file(tmp_path, RETROARCH, 'user_language = "0"\n')
    account(writer, document)
    assert run(writer, "42", "retroarch") == 0
    assert 'video_rotation = "1"' in read(tmp_path, RETROARCH)


def test_a_toml_section_key_is_replaced(writer: Any, tmp_path: Path) -> None:
    engine_file(
        tmp_path,
        ".config/melonDS/melonDS.toml",
        "[Instance0.Firmware]\nLanguage = 1\n\n[Instance0.Window0]\nScreenRotation = 0\n",
    )
    account(writer, {"emulators": {"melonds": {"language": "fr", "rotation": 3}}})
    assert run(writer, "42", "melonds") == 0
    text = read(tmp_path, ".config/melonDS/melonDS.toml")
    assert "Language = 2" in text
    assert "ScreenRotation = 3" in text
    assert "[Instance0.Window0]" in text


def test_a_qt_config_value_and_its_default_are_written(
    writer: Any, tmp_path: Path
) -> None:
    engine_file(
        tmp_path,
        ".config/eden/qt-config.ini",
        "[Renderer]\nresolution_setup=3\nresolution_setup\\default=true\n\n[System]\nlanguage_index=1\nlanguage_index\\default=true\n",
    )
    account(writer, {"resolution": 2, "emulators": {"eden": {"language": "ko"}}})
    assert run(writer, "42", "eden") == 0
    text = read(tmp_path, ".config/eden/qt-config.ini")
    assert "resolution_setup=2" in text
    assert "resolution_setup\\default=false" in text
    assert "resolution_setup\\default=true" not in text
    assert "language_index=7" in text
    assert "language_index\\default=false" in text


def test_a_qt_config_key_missing_from_its_section_is_appended(
    writer: Any, tmp_path: Path
) -> None:
    engine_file(
        tmp_path,
        ".config/azahar-emu/qt-config.ini",
        "[Layout]\nscreen_gap\\default=true\n\n[Miscellaneous]\n",
    )
    account(writer, {"emulators": {"azahar": {"rotation": 1}}})
    assert run(writer, "42", "azahar") == 0
    text = read(tmp_path, ".config/azahar-emu/qt-config.ini")
    assert "upright_screen=true" in text
    assert "upright_screen\\default=false" in text
    assert "[Miscellaneous]" in text


def test_an_ini_section_missing_entirely_is_created(
    writer: Any, tmp_path: Path
) -> None:
    # The live GFX.ini of the deployed box carries no [Settings] key yet:
    # the writer appends the section.
    engine_file(tmp_path, ".config/dolphin-emu/GFX.ini", "[Hardware]\nVSync = False\n")
    account(writer, {"resolution": 3})
    assert run(writer, "42", "dolphin-emu") == 0
    text = read(tmp_path, ".config/dolphin-emu/GFX.ini")
    assert "[Settings]" in text
    assert "InternalResolution = 3" in text
    assert "VSync = False" in text


def test_a_json_document_keeps_its_other_keys(writer: Any, tmp_path: Path) -> None:
    engine_file(
        tmp_path,
        ".config/Ryujinx/Config.json",
        json.dumps(
            {"version": 73, "res_scale": 1, "system_language": "AmericanEnglish"}
        ),
    )
    account(writer, {"resolution": 4, "emulators": {"ryujinx": {"language": "fr"}}})
    assert run(writer, "42", "ryujinx") == 0
    document = json.loads(read(tmp_path, ".config/Ryujinx/Config.json"))
    assert document == {
        "version": 73,
        "res_scale": 4,
        "system_language": "French",
    }


def test_an_xml_tag_is_replaced_and_warns_when_absent(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    engine_file(
        tmp_path,
        ".config/Cemu/settings.xml",
        "<content>\n  <console_language>1</console_language>\n</content>\n",
    )
    account(writer, {"emulators": {"cemu": {"language": "fr"}}})
    assert run(writer, "42", "cemu") == 0
    assert "<console_language>2</console_language>" in read(
        tmp_path, ".config/Cemu/settings.xml"
    )
    engine_file(tmp_path, ".config/Cemu/settings.xml", "<content/>\n")
    assert run(writer, "42", "cemu") == 0
    assert "no <console_language>" in capsys.readouterr().err


def test_an_unset_option_writes_nothing(writer: Any, tmp_path: Path) -> None:
    before = "[Instance0.Firmware]\nLanguage = 1\n"
    path = engine_file(tmp_path, ".config/melonDS/melonDS.toml", before)
    account(writer, {"resolution": 2})
    assert run(writer, "42", "melonds") == 0
    assert path.read_text(encoding="utf-8") == before  # no melonds resolution row


def test_a_missing_account_file_or_an_invalid_one_starts_nothing(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert run(writer, "42", "melonds") == 0
    documents = Path(writer.STATE) / "settings"
    assert not list(documents.glob("*")) or all(
        p.name == "42.json" for p in documents.glob("*")
    )
    account(writer, [1, 2])
    assert run(writer, "42", "melonds") == 0
    assert "not an object" in capsys.readouterr().err


def test_an_invalid_account_name_is_refused(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = "[Instance0.Firmware]\nLanguage = 1\n"
    path = engine_file(tmp_path, ".config/melonDS/melonDS.toml", before)
    account(writer, {"emulators": {"melonds": {"language": "fr"}}}, name="../escape")
    assert run(writer, "../escape", "melonds") == 0
    assert "invalid account name" in capsys.readouterr().err
    assert path.read_text(encoding="utf-8") == before


def test_an_unknown_semantic_is_never_invented(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = "[Instance0.Firmware]\nLanguage = 1\n"
    path = engine_file(tmp_path, ".config/melonDS/melonDS.toml", before)
    document: Any = {"emulators": {"melonds": {"language": "xx"}}}
    account(writer, document)
    assert run(writer, "42", "melonds") == 0
    assert path.read_text(encoding="utf-8") == before
    assert "no literal for 'xx'" in capsys.readouterr().err


def test_multi_key_options_write_every_row_and_a_local_map_overrides(
    writer: Any, tmp_path: Path
) -> None:
    engine_file(
        tmp_path,
        RETROARCH,
        'video_aspect_ratio = "1.777780"\naspect_ratio_index = "0"\n',
    )
    account(writer, {"emulators": {"retroarch": {"aspect": "auto"}}})
    assert run(writer, "42", "retroarch") == 0
    text = read(tmp_path, RETROARCH)
    assert 'video_aspect_ratio = "1.777780"' in text
    assert 'aspect_ratio_index = "22"' in text
    # The local map row replaces the system row of the same identity.
    Path(writer.LOCAL_MAP).write_text(
        "retroarch\taspect\t{home}/"
        + RETROARCH
        + "\t\taspect_ratio_index\tconf\tauto=23 4:3= 16:9= \n",
        encoding="utf-8",
    )
    engine_file(
        tmp_path,
        RETROARCH,
        'video_aspect_ratio = "1.777780"\naspect_ratio_index = "0"\n',
    )
    assert run(writer, "42", "retroarch") == 0
    assert 'aspect_ratio_index = "23"' in read(tmp_path, RETROARCH)


def test_the_writer_only_touches_the_asked_engine(writer: Any, tmp_path: Path) -> None:
    before = "[Renderer]\nresolution_setup=3\n"
    path = engine_file(tmp_path, ".config/eden/qt-config.ini", before)
    engine_file(tmp_path, ".config/lichii/qt-config.ini", before)
    account(writer, {"emulators": {"lichii": {"language": "fr"}}})
    assert run(writer, "42", "lichii") == 0
    assert path.read_text(encoding="utf-8") == before


def test_a_row_the_gate_cannot_trust_is_skipped_with_a_warning_in_two_passes(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/x.toml\tS\tK"
        + "\nfake\trotation\t{home}/x.toml\tS\tK\tweird\tn=N\n",
        encoding="utf-8",
    )
    engine_file(tmp_path, "x.toml", "[S]\nK = 0\n")
    account(
        writer, {"emulators": {"melonds": {"rotation": 1}, "fake": {"rotation": 1}}}
    )
    assert run(writer, "42", "fake") == 0
    errors = capsys.readouterr().err
    assert "expected 7 tab-separated columns" in errors
    assert "malformed row" in errors
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/x.toml\t\tK\ttoml\t0=0 1=1 2=2 3=3\n",
        encoding="utf-8",
    )
    account(writer, {"emulators": {"melonds": {"rotation": 1}}})
    assert run(writer, "42", "melonds") == 0
    assert "row with no section" in capsys.readouterr().err


def test_a_target_that_cannot_be_read_or_written_is_reported_absent_file(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/absent.toml\tW\tK\ttoml\t0=0 1=1 2=2 3=3\n",
        encoding="utf-8",
    )
    account(writer, {"emulators": {"melonds": {"rotation": 1}}})
    assert run(writer, "42", "melonds") == 0
    assert "No such file" in capsys.readouterr().err


def test_broken_json_targets_and_documents_are_reported_as_warnings(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    Path(writer.LOCAL_MAP).write_text(
        "ryujinx\tlanguage\t{home}/broken.json\t\tsystem_language\tjson\tfr=French\n",
        encoding="utf-8",
    )
    engine_file(tmp_path, "broken.json", "{not json")
    account(writer, {"emulators": {"ryujinx": {"language": "fr"}}})
    assert run(writer, "42", "ryujinx") == 0
    errors = capsys.readouterr().err
    assert ": " in errors
    engine_file(tmp_path, "broken.json", "[1]")
    assert run(writer, "42", "ryujinx") == 0
    assert "not an object" in capsys.readouterr().err


def test_the_usage_is_answered_without_work_at_all(writer: Any) -> None:
    assert run(writer, "42") == 2
    assert run(writer) == 2


def test_a_row_the_gate_cannot_trust_is_skipped_with_a_warning(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/x.toml\tS\tK"  # 6 columns
        + "\nfake\trotation\t{home}/x.toml\tS\tK\tweird\tn=N\n",
        encoding="utf-8",
    )
    engine_file(tmp_path, "x.toml", "[S]\nK = 0\n")
    account(
        writer, {"emulators": {"melonds": {"rotation": 1}, "fake": {"rotation": 1}}}
    )
    assert run(writer, "42", "fake") == 0
    errors = capsys.readouterr().err
    assert "expected 7 tab-separated columns" in errors
    assert "malformed row" in errors
    # and a row that names no section for a sectioned encoding does nothing.
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/x.toml\t\tK\ttoml\t0=0 1=1 2=2 3=3\n",
        encoding="utf-8",
    )
    account(writer, {"emulators": {"melonds": {"rotation": 1}}})
    assert run(writer, "42", "melonds") == 0
    assert "row with no section" in capsys.readouterr().err


def test_a_target_that_cannot_be_read_or_written_is_reported(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # A missing target file is not fatal: the next launch has it back.
    Path(writer.LOCAL_MAP).write_text(
        "melonds\trotation\t{home}/absent.toml\tW\tK\ttoml\t0=0 1=1 2=2 3=3\n",
        encoding="utf-8",
    )
    account(writer, {"emulators": {"melonds": {"rotation": 1}}})
    assert run(writer, "42", "melonds") == 0
    assert "No such file" in capsys.readouterr().err


def test_broken_json_targets_and_documents_are_reported(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    Path(writer.LOCAL_MAP).write_text(
        "ryujinx\tlanguage\t{home}/broken.json\t\tsystem_language\tjson\tfr=French\n",
        encoding="utf-8",
    )
    engine_file(tmp_path, "broken.json", "{not json")
    account(writer, {"emulators": {"ryujinx": {"language": "fr"}}})
    assert run(writer, "42", "ryujinx") == 0
    errors = capsys.readouterr().err
    assert ": " in errors
    # a document that is a list, not an object
    engine_file(tmp_path, "broken.json", "[1]")
    assert run(writer, "42", "ryujinx") == 0
    assert "not an object" in capsys.readouterr().err


def test_the_usage_is_answered_without_work(writer: Any) -> None:
    assert run(writer, "42") == 2
    assert run(writer) == 2


def settings(writer: Any, **options: Any) -> None:
    account(writer, {"emulators": {"melonds": options}} if options else {})


MELON = ".config/melonDS/melonDS.toml"
FIRMWARE = "[Instance0.Firmware]\nLanguage = 1\n"


def test_what_one_account_changed_is_put_back_for_the_next(
    writer: Any, tmp_path: Path
) -> None:
    path = engine_file(tmp_path, MELON, FIRMWARE)
    settings(writer, language="fr", rotation=1)
    run(writer, "42", "melonds")
    assert "Language = 2" in path.read_text(encoding="utf-8")
    account(writer, {}, name="7")
    run(writer, "7", "melonds")
    assert path.read_text(encoding="utf-8") == FIRMWARE + "[Instance0.Window0]\n"


def test_a_value_the_player_changed_in_the_emulator_is_left(
    writer: Any, tmp_path: Path
) -> None:
    path = engine_file(tmp_path, MELON, FIRMWARE)
    settings(writer, language="fr")
    run(writer, "42", "melonds")
    path.write_text(FIRMWARE.replace("1", "4"), encoding="utf-8")
    settings(writer)
    run(writer, "42", "melonds")
    assert path.read_text(encoding="utf-8") == FIRMWARE.replace("1", "4")


@pytest.mark.parametrize(
    ("engine", "relative", "before", "options"),
    [
        (
            "retroarch",
            RETROARCH,
            'aspect_ratio_index = "22"\n',
            {"aspect": "4:3", "language": "fr"},
        ),
        (
            "eden",
            ".config/eden/qt-config.ini",
            "[System]\nlanguage_index=1\nlanguage_index\\default=true\n",
            {"language": "fr"},
        ),
        (
            "ryujinx",
            ".config/Ryujinx/Config.json",
            '{\n  "version": 73\n}\n',
            {"language": "fr"},
        ),
        (
            "cemu",
            ".config/Cemu/settings.xml",
            "<content><console_language>1</console_language></content>\n",
            {"language": "fr"},
        ),
    ],
)
def test_every_encoding_is_restored(
    writer: Any,
    tmp_path: Path,
    engine: str,
    relative: str,
    before: str,
    options: dict[str, str],
) -> None:
    path = engine_file(tmp_path, relative, before)
    account(writer, {"emulators": {engine: options}})
    run(writer, "42", engine)
    assert path.read_text(encoding="utf-8") != before
    writer.apply(writer.STATE, writer.HOME, "", engine)
    assert path.read_text(encoding="utf-8") == before


def test_the_dialog_offers_what_the_map_writes(writer: Any) -> None:
    assert writer.choices("azahar") == {
        "resolution": [1, 2, 3, 4],
        "rotation": [0, 1],
    }
    assert writer.choices("retroarch")["aspect"] == ["4:3", "16:9", "auto"]
    assert writer.choices(None) == {}


def test_a_document_is_stored_per_account(writer: Any) -> None:
    document = {"resolution": 2, "emulators": {"melonds": {"language": "fr"}}}
    assert writer.load(writer.STATE, "42") == {}
    assert writer.save(writer.STATE, "42", document) == document
    assert writer.load(writer.STATE, "42") == document
    assert writer.load(writer.STATE, "7") == {}


@pytest.mark.parametrize(
    "document",
    [
        [],
        {"volume": 1},
        {"resolution": 9},
        {"resolution": True},
        {"emulators": []},
        {"emulators": {"../x": {}}},
        {"emulators": {"melonds": []}},
        {"emulators": {"melonds": {"language": "french"}}},
        {"emulators": {"melonds": {"aspect": "2:1"}}},
        {"emulators": {"melonds": {"rotation": 4}}},
        {"emulators": {"melonds": {"volume": 1}}},
    ],
)
def test_a_wrong_document_is_refused(writer: Any, document: Any) -> None:
    with pytest.raises(ValueError, match="invalid"):
        writer.save(writer.STATE, "42", document)


@pytest.mark.parametrize("name", ["", "../1", "a", "1" * 21])
def test_only_an_account_id_names_a_document(writer: Any, name: str) -> None:
    with pytest.raises(ValueError, match="invalid account"):
        writer.load(writer.STATE, name)


def row(encoding: str, section: str = "S", key: str = "K") -> dict[str, str]:
    return {"encoding": encoding, "section": section, "key": key}


@pytest.mark.parametrize(
    ("encoding", "literal", "after"),
    [("toml", None, "[A]\n"), ("conf", "", "[A]\n"), ("other", "1", "[A]\n")],
)
def test_nothing_to_write_leaves_the_file(
    writer: Any, tmp_path: Path, encoding: str, literal: str | None, after: str
) -> None:
    path = engine_file(tmp_path, "f", "[A]\n")
    writer.write_values(str(path), row(encoding), literal)
    assert path.read_text(encoding="utf-8") == after


@pytest.mark.parametrize(
    ("encoding", "text"),
    [("json", "{broken"), ("json", "[1]"), ("ini", None), ("toml", "dir")],
)
def test_a_direct_write_that_fails_is_reported(
    writer: Any,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    encoding: str,
    text: str | None,
) -> None:
    path = tmp_path / "f"
    if text == "dir":
        # A directory where the temporary file would go refuses the write.
        path.write_text("", encoding="utf-8")
        (tmp_path / "f.astralemu.tmp").mkdir()
    elif text is not None:
        path.write_text(text, encoding="utf-8")
    writer.write_values(str(path), row(encoding), "1")
    assert str(path) in capsys.readouterr().err


def test_a_second_launch_keeps_the_first_original(writer: Any, tmp_path: Path) -> None:
    path = engine_file(tmp_path, MELON, FIRMWARE)
    settings(writer, language="fr")
    run(writer, "42", "melonds")
    run(writer, "42", "melonds")
    settings(writer)
    run(writer, "42", "melonds")
    assert path.read_text(encoding="utf-8") == FIRMWARE


def test_an_unreadable_record_of_originals_is_reported(
    writer: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    engine_file(tmp_path, ".local/share/astralemu/options-originals.json", "{no")
    assert run(writer, "42", "melonds") == 0
    assert "42: " in capsys.readouterr().err


def test_the_script_runs_as_a_command(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.argv", [str(OPTIONS)])
    with pytest.raises(SystemExit) as stopped:
        runpy.run_path(str(OPTIONS), run_name="__main__")
    assert stopped.value.code == 2
