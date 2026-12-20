# AstralEmu Server

A plain Docker Compose stack: [RomM](https://github.com/rommapp/romm) (ROM
library, metadata, saves) next to a GPU-accelerated Steam and EmuDeck desktop
([Steam Headless](https://github.com/Steam-Headless/docker-steam-headless))
that reads the same ROM folders. ROMs are stored once.

Pair it with [romm-sync](https://github.com/AstralEmu/romm-sync) to sync
games, saves and BIOS files between RomM and the emulators.

## Requirements

- Docker with the Compose plugin.
- An NVIDIA GPU with the NVIDIA Container Toolkit (`runtime: nvidia`),
  driver 580 or newer (595.80 or newer preferred) for the streaming sidecar.
  Run `sudo nvidia-modprobe --modeset` once on the host so
  `/dev/nvidia-modeset` exists.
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

Portainer: create a stack from the web editor, paste `docker-compose.yml`, put
the `.env` values in the stack's environment variables and deploy. Nothing else
has to be copied: the steam-headless image is built from this repository
(`docker/steam`) by the same deployment, and everything else is pulled.

The build reads `main`; before the first release lands there, set
`STEAM_BUILD_CONTEXT=https://github.com/AstralEmu/AstralEmu-Server.git#<branch>:docker/steam`
and `ASTRALEMU_NGINX_BUILD_CONTEXT=...#<branch>:docker/nginx`
in the stack's environment variables to build from a branch.

| Service | Address |
| --- | --- |
| RomM | `http://<host>:8090` (`ROMM_PORT`, never 8080: Steam uses it on the host network for Decky Loader) |
| Front door (RomM + theme + the /steam and /access tabs) | `http://<host>:8081` (`ASTRALEMU_HTTP_PORT`) |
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

## Steam integration and streaming (front door)

RomM is not modified. An `nginx` service in this stack is the one origin:
it proxies RomM byte for byte, except for three additions injected on the way
out, and it guards the streaming paths.

- `/`: RomM with the AstralEmu theme (Astraloid wallpaper, logo and colours)
  and **Steam** and **Access** entries in its menu. Every Play of RomM (game
  page, cards, list rows, menus, its own player routes) starts the game on the
  streaming box and lands on the Steam tab; a game page or card without a Play
  button gets one.
- `/steam` and `/access`: RomM's own pages, header and menu kept, showing the
  matching raw page in a frame over their content. Over the frame the header
  hides; it comes back when the pointer touches the top edge and hides again
  when the pointer leaves it.
- `/steampage/`: the raw Moonlight (WebRTC) session as a bare screen. It goes
  straight into the Sunshine app named by `SUNSHINE_GAMING_APP` (default
  `Steam Big Picture`), with the video at the window's size in device pixels
  and no sidebar or top bar. The fullscreen button shows on hover, and
  connection errors stay visible. Until a host is paired and reachable, the
  bridge's own pages show instead. Sunshine encodes on the GPU of the
  `steam-headless` service; the bridge only re-packetises and the browser
  decodes, so it needs no GPU of its own.

  **Serve it over HTTPS.** The browser only exposes the Gamepad API, the
  keyboard lock and the WebCodecs decoder in a secure context, so over plain
  HTTP a controller never appears in the bridge's page and the video falls back
  to a slower decoder. The stack's own port is HTTP on purpose: TLS belongs to
  the reverse proxy in front (see "Behind a reverse proxy").
- `/accesspage/`: the streaming box's own web UI (Steam Headless UI), signed in
  by the front door through `/accesspage/login`.
- `/sunshine/`: Sunshine's own page, for pairing and configuration.

`/steam/` and `/access/` redirect (302) to the `/steam` and `/access` tabs.
`/steampage` and `/accesspage` redirect (301) to the address with the trailing
slash, because the raw pages load their assets by relative URL.

`/steampage/`, `/accesspage/`, `/sunshine/`, `POST /_astralemu/launch` and
`POST /_astralemu/display` sit behind `auth_request`: nginx asks RomM who the
visitor is (`GET /api/users/me` with the visitor's cookie) and refuses anything
but a valid session (a page redirects to `/login`, the two POST addresses answer
403). A forged or stale cookie is refused by RomM itself (the session lives
server-side, in Redis). The two POST addresses accept no other method and no
body over 4 KiB, and their endpoint refuses a cross-site `Origin`.

### Play on the server

One fixed non-Steam shortcut, **AstralEmu Play** (renamed with
`ASTRALEMU_PLAY_NAME`), is installed before Steam starts. `POST
/_astralemu/launch` records the requested game in the `steam-headless`
service, switches the box to Gaming Mode and starts that shortcut with
`steam://rungameid`, so a new game never needs a Steam restart. A game whose
console has no emulator on the box is answered with a 422, and the page shows
the message. `/_astralemu/steam-map.json` is still served, but the browser does
not read it. After a session switch, Decky Loader is restarted so its plugins
stay attached.

### Picture shape

Play passes the console to the stream page as
`/steampage/?platform=<slug>`, where `<slug>` is RomM's platform slug.
`docker/nginx/systems.json` gives the native size of 155 RomM slugs, taken from
the cores of the RomM fork's player. When the window is portrait and the game is
wider than it is tall, the stream takes the game's shape and the picture is
turned a quarter turn. Otherwise, and for a console absent from the file or a
page without `platform`, the stream keeps the window's shape, upright. A window
that changes size restarts the stream at the new size, and the box's display is
set to that size first (`POST /_astralemu/display`).

A reverse proxy in front (Traefik or any other) publishes this one service;
nothing else needs a route.

The RomM session is the only sign-in. For `/steampage/` the door names the
Moonlight user (`MOONLIGHT_USER`) in a header the bridge trusts: anyone
reaching the bridge directly, without the door, could set that header. The
bridge runs on the host network (see below) and its port (`MOONLIGHT_BIND_HOST`
and `MOONLIGHT_BIND_PORT`, `127.0.0.1:8095` by default) listens on the loopback
only, so only the host itself, the door included, can reach it. If you move
`MOONLIGHT_BIND_HOST` off the loopback, the trust extends to every network that
can reach that address. For `/accesspage/` the door signs in to the desktop
web UI with `SHUI_USERNAME` and `USER_PASSWORD`; if that password was changed
inside the container, the sign-in fails until the two match again. Every RomM
account therefore reaches the same streaming session.

### Pairing the browser session with Sunshine (once)

The bridge speaks Moonlight to Sunshine; the first time, the two must trust each
other, and the trust lives in the bridge's data folder (`MOONLIGHT_DATA_DIR`).

1. Open `/steampage/`: the bridge creates its administrator from `MOONLIGHT_USER`
   on the first visit.
2. Add a host with the address Sunshine listens on; the bridge pairs with the PIN
   Sunshine shows. The bridge shipped here follows Sunshine 2026's protocol, which
   wants a `pairing_id` alongside the PIN: a client that posts the bare PIN gets
   `pairing_id must contain exactly 32 hexadecimal characters` and a pairing error.
   The trust is kept in `MOONLIGHT_DATA_DIR`, so this is once per stack.
3. Reload `/steampage/`: it opens the `SUNSHINE_GAMING_APP` session directly,
   with no UI around the picture.

Sunshine's own web password is set from inside the box:
`HOME=/home/steamheadless /usr/local/libexec/steam-headless/sunshine --creds <user> <password>`
then restart `steam-headless-sunshine`. Sunshine 2026 and later refuse a bare
PIN submission on `/api/pin` (it wants `pairing_id`); a client that follows the
current protocol (the bridge shipped here does) handles that, an older one fails
with a pairing error.

## Behind a reverse proxy

Publish the front door's one port and let it own every path. The proxy must keep
the WebSocket upgrade (the session signalling) and must not buffer the stream.

Traefik, one router, no path rewrite:

```yaml
# labels on the nginx service
traefik.enable: "true"
traefik.http.routers.astralemu.rule: "Host(`romm.example.org`)"
traefik.http.routers.astralemu.entrypoints: "websecure"
traefik.http.routers.astralemu.tls: "true"
traefik.http.routers.astralemu.tls.certresolver: "letsencrypt"
traefik.http.services.astralemu.loadbalancer.server.port: "8081"
```

**A hostname, never a path prefix.** RomM has no notion of a base path
(`ROMM_BASE_URL` only shapes links it prints, it never moves a route), and its
pages request `/api`, `/assets`, `/rom/...` from the site root, so serving it
under `https://host/romm/` would need RomM itself to be changed. The front door
therefore expects the site root; `/steam`, `/steampage/` and the other paths above are siblings of it.

The Moonlight bridge runs on the host network, as the streaming box does:
its ICE candidates then carry the host's own addresses and its media ports are
bound directly, where a bridge network would offer an address no browser can
route to and the session would stall while the checks never leave. Its UDP
range (40000-40100 by default, `MOONLIGHT_PORT_RANGE`) must be reachable from the
browser; for a browser outside the LAN, set `MOONLIGHT_PUBLIC_HOST` to the
address it uses.

## Controllers, keyboard layout, WebRTC

- `/dev/input` is a dedicated, size-limited tmpfs inside the container
  (`docker/steam/rootfs/etc/systemd/system/input-tmpfs.service`): `shinputd` creates the virtual
  device nodes there, and the dashboard flags any other mount layout under
  that path as unexpected. The tmpfs must stay mounted without `nodev`, or
  opening the virtual devices fails with `EACCES`.
- The kernel creates virtual input devices (char major 13) after the container
  starts, so the compose file carries `device_cgroup_rules: ["c 13:* rmw"]`.
  When the engine itself runs inside an LXC container, that container must
  allow the same major too (`lxc.cgroup2.devices.allow: c 13:* rwm`), or the
  compositor never opens the keyboard, mouse and gamepads.
- Controllers used in the streamed session are the **client's own**: the
  browser forwards its gamepad to the virtual controller that `shinputd`
  creates in the container. Do not bind `/dev/input` into the container:
  `shinputd` owns that directory and removes every node it did not create, so
  a bind mount there stops it with "device or resource busy".
- The stream page also plugs one standard gamepad of its own
  (`docker/nginx/steam-pad.js`), with or without a game, so Steam always has a
  controller, over plain http too. Its touch buttons show on touch screens and
  portrait windows, and the button beside fullscreen toggles them. A game opened
  from RomM draws its console's buttons (`docker/nginx/pads.json`); anything
  else draws the whole pad.
- Keyboard layout and WebRTC address are optional and need a file inside the
  image, because a container environment variable does not reach the services
  of the systemd that runs there. `examples/` holds ready drop-ins: copy the
  ones you want into `docker/steam/rootfs/` (same path as in the container),
  adjust the layout or interface, and the next build includes them.
  `00-xkb-layout.conf` goes to `/etc/systemd/system/service.d/`;
  `shui-webrtc.sh` (to `/usr/local/bin/shui-webrtc`) and `shui-webrtc.conf`
  (to `/etc/systemd/system/steam-headless-shui.service.d/10-webrtc.conf`)
  advertise the interface address for WebRTC. From outside the LAN, forward
  the same UDP port on the router.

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
