"""Small helpers for the AstralEmu Decky plugin.

The frontend only needs the address of the RomM front door (the nginx of the
stack). It is read from /etc/astralemu/ui-url, written by the provisioning, with
an environment override for a host-side run.
"""
import os

try:
    import decky  # Decky Loader 3.x module name
except ImportError:  # the older name, still shipped by some images
    import decky_plugin as decky  # type: ignore

URL_FILE = os.environ.get("ASTRALEMU_UI_URL_FILE", "/etc/astralemu/ui-url")
DEFAULT_URL = "http://127.0.0.1:8081/"


class Plugin:
    async def get_url(self):
        """Address the browser should open for RomM, trailing slash included."""
        value = os.environ.get("ASTRALEMU_UI_URL", "")
        if not value:
            try:
                with open(URL_FILE, encoding="utf-8") as handle:
                    value = handle.read().strip()
            except OSError:
                value = ""
        value = value or DEFAULT_URL
        return value if value.endswith("/") else value + "/"

    async def _main(self):
        decky.logger.info("AstralEmu plugin loaded")

    async def _unload(self):
        decky.logger.info("AstralEmu plugin unloaded")
