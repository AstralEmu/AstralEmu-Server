"""Tests for the AstralEmu Decky plugin helpers."""

import asyncio
import importlib.machinery
import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = ROOT / "docker/steam/rootfs/usr/share/astralemu-decky/astralemu-romm/main.py"


class FakeLogger:
    def __init__(self) -> None:
        self.messages: list[str] = []

    def info(self, message: str) -> None:
        self.messages.append(message)


def load_plugin(name: str) -> Any:
    loader = importlib.machinery.SourceFileLoader(name, str(MAIN))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    loader.exec_module(module)
    return module


@pytest.fixture()
def plugin(monkeypatch: pytest.MonkeyPatch) -> Any:
    logger = FakeLogger()
    monkeypatch.setitem(sys.modules, "decky", SimpleNamespace(logger=logger))
    module = load_plugin("astralemu_plugin")
    module.logger = logger
    return module


def test_plugin_uses_the_decky_module(monkeypatch: pytest.MonkeyPatch) -> None:
    logger = FakeLogger()
    decky = SimpleNamespace(logger=logger)
    monkeypatch.setitem(sys.modules, "decky", decky)
    module = load_plugin("astralemu_plugin_decky")
    instance = module.Plugin()
    asyncio.run(instance._main())
    asyncio.run(instance._unload())
    assert logger.messages == ["AstralEmu plugin loaded", "AstralEmu plugin unloaded"]


def test_plugin_falls_back_to_the_legacy_module(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    logger = FakeLogger()
    monkeypatch.delitem(sys.modules, "decky", raising=False)
    monkeypatch.setitem(sys.modules, "decky_plugin", SimpleNamespace(logger=logger))
    module = load_plugin("astralemu_plugin_legacy")
    asyncio.run(module.Plugin()._main())
    assert logger.messages == ["AstralEmu plugin loaded"]


def test_get_url_uses_the_environment_override(
    plugin: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ASTRALEMU_UI_URL", "http://box:9000")
    assert asyncio.run(plugin.Plugin().get_url()) == "http://box:9000/"


def test_get_url_keeps_an_existing_trailing_slash(
    plugin: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ASTRALEMU_UI_URL", "http://box:9000/")
    assert asyncio.run(plugin.Plugin().get_url()) == "http://box:9000/"


def test_get_url_reads_the_url_file(
    plugin: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("ASTRALEMU_UI_URL", raising=False)
    url_file = tmp_path / "ui-url"
    url_file.write_text("http://file:8081\n", encoding="utf-8")
    monkeypatch.setattr(plugin, "URL_FILE", str(url_file))
    assert asyncio.run(plugin.Plugin().get_url()) == "http://file:8081/"


def test_get_url_falls_back_when_the_file_is_missing(
    plugin: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("ASTRALEMU_UI_URL", raising=False)
    monkeypatch.setattr(plugin, "URL_FILE", str(tmp_path / "missing"))
    assert asyncio.run(plugin.Plugin().get_url()) == plugin.DEFAULT_URL


def test_get_url_falls_back_when_the_file_is_empty(
    plugin: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("ASTRALEMU_UI_URL", raising=False)
    blank = tmp_path / "ui-url"
    blank.write_text("\n", encoding="utf-8")
    monkeypatch.setattr(plugin, "URL_FILE", str(blank))
    assert asyncio.run(plugin.Plugin().get_url()) == plugin.DEFAULT_URL
