# AstralEmu Server

A plain Docker Compose stack: [RomM](https://github.com/rommapp/romm) (ROM
library, metadata, saves) next to a GPU-accelerated Steam and EmuDeck desktop
([Steam Headless](https://github.com/Steam-Headless/docker-steam-headless))
that reads the same ROM folders. ROMs are stored once.

Pair it with [romm-sync](https://github.com/AstralEmu/romm-sync) to sync
games, saves and BIOS files between RomM and the emulators.

## Requirements

- Docker with the Compose plugin.
- An NVIDIA GPU with the NVIDIA Container Toolkit (`runtime: nvidia`).
- On the host, the `uinput`, `uhid` and `fuse` kernel devices
  (`/dev/uinput`, `/dev/uhid`, `/dev/fuse`). `uhid` is what the
  container-local virtual gamepads and keyboards are built on.
- If the stack runs inside an unprivileged LXC container, the container
  cannot create device nodes at all (`mknod` is refused by the kernel), so
  the virtual input devices fail; such a deployment needs a privileged LXC.

## Run

1. `cp .env.example .env`
2. Fill the required values in `.env` (the file explains each one).
   Compose refuses to start while a required value is empty.
3. `docker compose up -d`

| Service | Address |
| --- | --- |
| RomM | `http://<host>:8080` (`ROMM_PORT`) |
| Steam desktop (SHUI web UI) | `https://<host>:8483` (self-signed certificate) |
| Sunshine (Moonlight) | `https://<host>:47990` |

## Storage

Everything lives under `./data` unless you set the `*_DIR` variables.

| Path | Content |
| --- | --- |
| `${ROMM_LIBRARY_DIR}/roms/<platform>` | The ROMs, shared by RomM and the emulators |
| `${STEAM_HOME_DIR}/Emulation/{bios,saves}` | EmuDeck BIOS and save folders |
| `${STEAM_GAMES_DIR}` | Steam library (`/mnt/games` in the container) |

The `steam-init` one-shot service prepares the home folder owner so the
mounted ROM folder does not leave root-owned parents behind.

## Controllers, keyboard layout, WebRTC

- `/dev/input` is a dedicated, size-limited tmpfs inside the container
  (`config/systemd/input-tmpfs.service`): `shinputd` creates the virtual
  device nodes there, and the dashboard flags any other mount layout under
  that path as unexpected.
- Controllers used in the streamed session are the **client's own**: the
  browser forwards its gamepad to the virtual controller that `shinputd`
  creates in the container. Do not bind `/dev/input` into the container:
  `shinputd` owns that directory and removes every node it did not create, so
  a bind mount there stops it with "device or resource busy".
- Keyboard layout: mount a drop-in in `/etc/systemd/system/service.d/`, for
  example `config/systemd/00-xkb-layout.conf` (`XKB_DEFAULT_LAYOUT=fr`).
- WebRTC: the streamed media is UDP to the container, so the browser must
  reach a published address. `config/systemd/shui-webrtc.conf` and
  `shui-webrtc.sh` compute the interface address and pass
  `-webrtc-public-ip` to the web UI. Mount that drop-in next to the shui unit
  drop-in directory. From outside the LAN, forward the same UDP port on the
  router.

RomM expects each ROM folder to be named after its platform slug. If an
emulator folder uses another name, map it in `config/config.yml`
(`system.platforms`, see the RomM documentation).

## GPU

`NVIDIA_VISIBLE_DEVICES` selects the GPU by index or UUID (`nvidia-smi -L`).
The default is every GPU.

## Security notes

- The Steam container runs with `SYS_ADMIN`, `NET_ADMIN`, `SYS_NICE`,
  `DAC_READ_SEARCH`, `SYS_PTRACE`, an
  unconfined seccomp/AppArmor profile and host networking. This is what
  Steam Headless needs for Steam, controllers and Sunshine; run it on a
  trusted network only.
- RomM is published on all host addresses by default; put it behind a
  reverse proxy with TLS before exposing it.
- No default password exists: secrets are required in `.env`.
