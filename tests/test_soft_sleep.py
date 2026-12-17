"""Tests for astralemu-soft-sleep and astralemu-sleep-state.

Steam's "Mettre en veille" ends in logind's Suspend. The container cannot
suspend its host, so systemd-suspend.service runs astralemu-soft-sleep, which
returns on the first input event so that logind announces the resume. The
devices are FIFOs here: they carry the same struct input_event records.
"""

import errno
import importlib.machinery
import importlib.util
import os
import runpy
import stat
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
BINARIES = ROOT / "docker/steam/rootfs/usr/local/bin"
SOFT_SLEEP = BINARIES / "astralemu-soft-sleep"
SLEEP_STATE = BINARIES / "astralemu-sleep-state"

EV_SYN, EV_KEY, EV_REL, EV_ABS, EV_MSC = 0, 1, 2, 3, 4


def load() -> Any:
    loader = importlib.machinery.SourceFileLoader(
        "astralemu_soft_sleep", str(SOFT_SLEEP)
    )
    spec = importlib.util.spec_from_loader(loader.name, loader)
    assert spec is not None
    module: Any = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


@pytest.fixture
def soft(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    module = load()
    monkeypatch.setattr(module, "INPUT_GLOB", str(tmp_path / "event*"))
    monkeypatch.setattr(module, "GRACE", 0.0)
    monkeypatch.setattr(module, "RESCAN", 0.05)
    return module


def event(kind: int) -> bytes:
    return load().EVENT.pack(0, 0, kind, 0, 0)


def device(tmp_path: Path, name: str) -> int:
    """Create a FIFO standing in for an event node; return its writer end."""
    path = tmp_path / name
    os.mkfifo(path)
    return os.open(path, os.O_RDWR)


def after(delay: float, action: Any) -> threading.Thread:
    def run() -> None:
        time.sleep(delay)
        action()

    thread = threading.Thread(target=run)
    thread.start()
    return thread


def test_attach_opens_each_device_once_and_skips_the_unopenable(
    soft: Any, tmp_path: Path
) -> None:
    device(tmp_path, "event0")
    (tmp_path / "event9").symlink_to(tmp_path / "gone")
    devices: dict[str, int] = {}
    soft.attach(devices)
    soft.attach(devices)
    assert list(devices) == [str(tmp_path / "event0")]


@pytest.mark.parametrize("kind", [EV_KEY, EV_REL, EV_ABS])
def test_a_key_motion_or_axis_event_is_activity(
    soft: Any, tmp_path: Path, kind: int
) -> None:
    writer = device(tmp_path, "event0")
    devices: dict[str, int] = {}
    soft.attach(devices)
    os.write(writer, event(kind))
    assert soft.poll(devices, 1.0) is True


def test_sync_and_misc_records_and_torn_records_are_not_activity(
    soft: Any, tmp_path: Path
) -> None:
    writer = device(tmp_path, "event0")
    devices: dict[str, int] = {}
    soft.attach(devices)
    os.write(writer, event(EV_SYN) + event(EV_MSC) + b"torn")
    assert soft.poll(devices, 1.0) is False


def test_a_quiet_device_times_out(soft: Any, tmp_path: Path) -> None:
    device(tmp_path, "event0")
    devices: dict[str, int] = {}
    soft.attach(devices)
    assert soft.poll(devices, 0.05) is False


def test_a_device_that_went_away_is_dropped(soft: Any, tmp_path: Path) -> None:
    writer = device(tmp_path, "event0")
    devices: dict[str, int] = {}
    soft.attach(devices)
    os.close(writer)
    assert soft.poll(devices, 1.0) is False
    assert devices == {}


def test_a_read_error_drops_the_device_but_a_retry_keeps_it(
    soft: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    writer = device(tmp_path, "event0")
    devices: dict[str, int] = {}
    soft.attach(devices)
    os.write(writer, event(EV_KEY))
    for code, kept in ((errno.EAGAIN, 1), (errno.ENODEV, 0)):

        def fail(_fd: int, _size: int, code: int = code) -> bytes:
            raise OSError(code, "read failed")

        with monkeypatch.context() as scoped:
            scoped.setattr(soft.os, "read", fail)
            assert soft.poll(devices, 1.0) is False
        assert len(devices) == kept


def test_main_wakes_on_the_first_activity(
    soft: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    writer = device(tmp_path, "event0")
    os.write(writer, event(EV_KEY))
    assert soft.main() == 0
    err = capsys.readouterr().err
    assert "asleep" in err
    assert "waking" in err


def test_main_ignores_what_happens_during_the_grace_period(
    soft: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(soft, "GRACE", 0.3)
    writer = device(tmp_path, "event0")
    os.write(writer, event(EV_KEY))  # the click that started the sleep
    wake = after(0.6, lambda: os.write(writer, event(EV_REL)))
    started = time.monotonic()
    assert soft.main() == 0
    wake.join()
    assert time.monotonic() - started >= 0.55


def test_main_waits_for_a_device_to_appear(soft: Any, tmp_path: Path) -> None:
    def plug() -> None:
        os.write(device(tmp_path, "event0"), event(EV_ABS))

    plugged = after(0.2, plug)
    assert soft.main() == 0
    plugged.join()


def test_main_picks_up_a_device_that_appears_while_another_is_idle(
    soft: Any, tmp_path: Path
) -> None:
    device(tmp_path, "event0")

    def plug() -> None:
        os.write(device(tmp_path, "event1"), event(EV_KEY))

    plugged = after(0.2, plug)
    assert soft.main() == 0
    plugged.join()


def test_run_as_a_program_exits_zero_on_input(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    writer = device(tmp_path, "event0")
    os.write(writer, event(EV_KEY))
    monkeypatch.setenv("ASTRALEMU_SLEEP_INPUT_GLOB", str(tmp_path / "event*"))
    monkeypatch.setenv("ASTRALEMU_SLEEP_GRACE", "0")
    monkeypatch.setenv("ASTRALEMU_SLEEP_RESCAN", "0.05")
    with pytest.raises(SystemExit) as stop:
        runpy.run_path(str(SOFT_SLEEP), run_name="__main__")
    assert stop.value.code == 0


def stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    path.chmod(0o755)


def run_state(
    tmp_path: Path, account: str, real: Path | None = None
) -> subprocess.CompletedProcess[str]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    stub(bin_dir, "systemctl", f"echo '{account}'\n")
    stub(bin_dir, "mount", f"echo \"$@\" >> '{tmp_path}/mounts'\n")
    sys_state = real if real is not None else tmp_path / "sys-state"
    if real is None:
        sys_state.write_text("freeze mem disk\n", encoding="utf-8")
    return subprocess.run(
        [str(SLEEP_STATE)],
        capture_output=True,
        text=True,
        check=False,
        env={
            **os.environ,
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "ASTRALEMU_SLEEP_REAL": str(sys_state),
            "ASTRALEMU_SLEEP_STATE_DIR": str(tmp_path / "run"),
            "ASTRALEMU_POLKIT_RULES_DIR": str(tmp_path / "rules"),
            "ASTRALEMU_MOUNT": str(bin_dir / "mount"),
        },
    )


def test_the_stand_in_lists_the_real_states_and_is_bound_over_the_real_file(
    tmp_path: Path,
) -> None:
    done = run_state(tmp_path, "gamer")
    assert done.returncode == 0
    stand_in = tmp_path / "run" / "power-state"
    assert stand_in.read_text(encoding="utf-8") == "freeze mem disk\n"
    assert stat.S_IMODE(stand_in.stat().st_mode) == 0o644
    assert (tmp_path / "mounts").read_text(encoding="utf-8").split() == [
        "--bind",
        str(stand_in),
        str(tmp_path / "sys-state"),
    ]


def test_only_suspend_is_allowed_and_only_for_the_steam_account(tmp_path: Path) -> None:
    run_state(tmp_path, "gamer")
    rules = (tmp_path / "rules" / "39-astralemu-soft-sleep.rules").read_text(
        encoding="utf-8"
    )
    assert 'subject.user == "gamer"' in rules
    assert '"org.freedesktop.login1.suspend"' in rules
    assert "suspend-multiple-sessions" in rules
    for denied in ("power-off", "reboot", "halt", "hibernate"):
        assert denied not in rules


@pytest.mark.parametrize("account", ["", 'bad"name', "a b"])
def test_an_unusable_account_writes_no_rule_and_says_so(
    tmp_path: Path, account: str
) -> None:
    done = run_state(tmp_path, account)
    assert done.returncode == 0
    assert "soft sleep stays refused" in done.stderr
    assert not (tmp_path / "rules").exists()


def test_without_a_readable_sleep_state_nothing_is_done(tmp_path: Path) -> None:
    done = run_state(tmp_path, "gamer", real=tmp_path / "missing")
    assert done.returncode == 0
    assert not (tmp_path / "run").exists()
    assert not (tmp_path / "mounts").exists()
