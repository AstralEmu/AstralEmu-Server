"""Tests for astralemu-launch: the rule chosen, and how the game path travels."""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAUNCH = ROOT / "docker/steam/rootfs/usr/local/bin/astralemu-launch"


def run(
    home: Path, system: str, rom: Path, *options: str, **env: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(LAUNCH), *options, system, str(rom)],
        cwd=home,
        env={"HOME": str(home), "PATH": os.environ["PATH"], **env},
        capture_output=True,
        text=True,
        check=False,
    )


def rules(home: Path, template: str, system: str = "snes") -> Path:
    folder = home / ".local/share/astralemu"
    folder.mkdir(parents=True)
    path = folder / "emulators.local.conf"
    path.write_text(system + "\t*\t" + template + "\n", encoding="utf-8")
    return path


def echo(home: Path) -> Path:
    """A stand-in for an emulator launcher: prints the arguments it receives."""
    path = home / "fake.sh"
    path.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def rom(home: Path, name: str) -> Path:
    path = home / name
    path.write_text("x", encoding="utf-8")
    return path


def test_the_rule_starts_the_game_with_its_path_as_one_argument(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [str(game)]


def test_a_name_with_spaces_stays_one_argument(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    # The rule quotes {rom}; the reference that replaces it must not add a
    # second pair of quotes, or the shell splits the path on its spaces.
    game = rom(tmp_path, "Game Name (USA).sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [str(game)]


def test_a_rom_name_is_data_never_a_shell_command(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    # Substitution runs even inside double quotes: a file named this way ran
    # 'touch PWNED' when the path itself was written into the command text.
    game = rom(tmp_path, "a$(touch PWNED).sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [str(game)]
    assert not (tmp_path / "PWNED").exists()


def test_check_names_the_command_and_starts_nothing(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game, "--check")
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == str(program) + ' "${ASTRALEMU_ROM}"'


def test_the_retroarch_session_overlay_is_appended(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' -L /cores/snes9x_libretro.so "{rom}"')
    overlay = tmp_path / ".local/share/astralemu/retroarch-session.cfg"
    overlay.parent.mkdir(parents=True, exist_ok=True)
    overlay.write_text('network_cmd_enable = "true"\n', encoding="utf-8")
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0
    assert f"--appendconfig={overlay}" in result.stdout


def test_the_button_mapping_joins_the_overlay(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' -L /cores/snes9x_libretro.so "{rom}"')
    overlay = tmp_path / ".local/share/astralemu/retroarch-session.cfg"
    overlay.parent.mkdir(parents=True, exist_ok=True)
    overlay.write_text('network_cmd_enable = "true"\n', encoding="utf-8")
    remap = tmp_path / "remap.cfg"
    remap.write_text('auto_remaps_enable = "true"\n', encoding="utf-8")
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game, ASTRALEMU_REMAP_CONFIG=str(remap))
    assert result.returncode == 0, result.stderr
    assert f"--appendconfig={overlay}|{remap}" in result.stdout


def test_a_launch_without_the_overlay_runs_unchanged(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' -L /cores/snes9x_libretro.so "{rom}"')
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0
    assert "appendconfig" not in result.stdout


def test_a_standalone_launch_takes_no_overlay(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    overlay = tmp_path / ".local/share/astralemu/retroarch-session.cfg"
    overlay.parent.mkdir(parents=True, exist_ok=True)
    overlay.write_text('network_cmd_enable = "true"\n', encoding="utf-8")
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0
    assert "appendconfig" not in result.stdout


def test_the_check_returns_the_plain_command(tmp_path: Path) -> None:
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' -L /cores/snes9x_libretro.so "{rom}"')
    overlay = tmp_path / ".local/share/astralemu/retroarch-session.cfg"
    overlay.parent.mkdir(parents=True, exist_ok=True)
    overlay.write_text('network_cmd_enable = "true"\n', encoding="utf-8")
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game, "--check")
    plain = f"{program} -L /cores/snes9x_libretro.so " + '"${ASTRALEMU_ROM}"\n'
    assert result.stdout == plain


def test_a_console_without_a_rule_is_refused(tmp_path: Path) -> None:
    rules(tmp_path, "/bin/true")
    game = rom(tmp_path, "Game.cue")
    result = run(tmp_path, "psx", game)
    assert result.returncode == 1
    assert "no emulator for psx" in result.stderr


def test_a_rule_whose_program_is_missing_is_skipped(tmp_path: Path) -> None:
    program = echo(tmp_path)
    path = rules(tmp_path, str(tmp_path) + '/missing.sh "{rom}"')
    path.write_text(
        path.read_text(encoding="utf-8") + "snes\t*\t" + str(program) + ' "{rom}"\n',
        encoding="utf-8",
    )
    game = rom(tmp_path, "Game.sfc")
    result = run(tmp_path, "snes", game)
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [str(game)]


# --- netplay: the validated flags join a RetroArch command only --------------


def netplay_run(tmp_path, system, rom_path, env_extra):
    return (
        run(tmp_path, system, rom_path)
        if env_extra is None
        else subprocess.run(
            [str(LAUNCH), system, str(rom_path)],
            cwd=tmp_path,
            env={"HOME": str(tmp_path), "PATH": os.environ["PATH"], **env_extra},
            capture_output=True,
            text=True,
            check=False,
        )
    )


def test_netplay_flags_join_the_retroarch_command(tmp_path):
    program2 = tmp_path / "ra.sh"
    program2.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\n", encoding="utf-8")
    program2.chmod(0o755)
    rules(
        tmp_path,
        str(program2) + ' "retroarch.sh" "{rom}"',
        system="retro",
    )
    game = rom(tmp_path, "Game.sfc")
    result = netplay_run(
        tmp_path,
        "retro",
        game,
        {"ASTRALEMU_NETPLAY_FLAGS": "-H --port 55435 --nick player"},
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines()[-5:] == [
        "-H",
        "--port",
        "55435",
        "--nick",
        "player",
    ]


def test_netplay_flags_ignore_other_emulators(tmp_path):
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    game = rom(tmp_path, "Game.sfc")
    result = netplay_run(
        tmp_path,
        "snes",
        game,
        {"ASTRALEMU_NETPLAY_FLAGS": "-H --port 55435"},
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [str(game)]


def test_netplay_flags_with_metacharacters_refuse(tmp_path):
    program2 = tmp_path / "ra.sh"
    program2.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\n", encoding="utf-8")
    program2.chmod(0o755)
    rules(tmp_path, str(program2) + ' "retroarch.sh" "{rom}"', system="retro")
    game = rom(tmp_path, "Game.sfc")
    for flags in ("-H; touch PWNED", "a`id`", "x$HOME", "(sub)"):
        result = netplay_run(
            tmp_path, "retro", game, {"ASTRALEMU_NETPLAY_FLAGS": flags}
        )
        assert result.returncode == 0, result.stderr
        # Nothing of a refused value reaches the command.
        assert result.stdout.splitlines()[-1] == str(game), flags
        assert not (tmp_path / "PWNED").exists(), flags


def test_no_netplay_flags_means_the_same_command(tmp_path):
    program = echo(tmp_path)
    rules(tmp_path, str(program) + ' "{rom}"')
    game = rom(tmp_path, "Game.sfc")
    assert netplay_run(tmp_path, "snes", game, None).stdout.splitlines() == [str(game)]
    assert netplay_run(tmp_path, "snes", game, {}).stdout.splitlines() == [str(game)]
