"""Small helpers for the AstralEmu Decky plugin.

The frontend only needs the address of the RomM front door (the nginx of the
stack). It is read from /etc/astralemu/ui-url, written by the provisioning, with
an environment override for a host-side run.
"""

import asyncio
import importlib
import os
from typing import Any


def _decky_logger() -> Any:
    """The logger of the Decky Loader module, under either of its names."""
    try:
        import decky
    except ImportError:  # the older name, still shipped by some images
        return importlib.import_module("decky_plugin").logger
    return decky.logger


logger = _decky_logger()

URL_FILE = os.environ.get("ASTRALEMU_UI_URL_FILE", "/etc/astralemu/ui-url")
DEFAULT_URL = "http://127.0.0.1:8081/"


def _read_url_file(path):
    """The URL stored on disk, or an empty string when the file is unreadable."""
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


class Plugin:
    async def get_url(self):
        """Address the browser should open for RomM, trailing slash included."""
        value = os.environ.get("ASTRALEMU_UI_URL", "")
        if not value:
            value = await asyncio.to_thread(_read_url_file, URL_FILE)
        value = value or DEFAULT_URL
        return value if value.endswith("/") else value + "/"

    async def _main(self):
        logger.info("AstralEmu plugin loaded")

    async def _unload(self):
        logger.info("AstralEmu plugin unloaded")
