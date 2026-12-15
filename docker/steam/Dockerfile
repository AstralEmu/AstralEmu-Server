# Steam Headless with the EmuDeck/Decky/RomM provisioning baked in, so the
# compose file alone deploys the whole stack (no file to copy next to it).
# Only files are added: scripts under /usr/local/bin and systemd units and
# drop-ins under /etc/systemd/system, all read by the systemd that boots in
# the container.
ARG STEAM_BASE_IMAGE=josh5/steam-headless:latest
FROM ${STEAM_BASE_IMAGE}

COPY rootfs/ /
