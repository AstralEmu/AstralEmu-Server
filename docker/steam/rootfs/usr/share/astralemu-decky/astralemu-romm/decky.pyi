"""Type stubs for the Decky Loader module the plugin runs under."""

class Logger:
    def info(self, message: str) -> None: ...

logger: Logger
