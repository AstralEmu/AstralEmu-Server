#!/bin/sh
# Start the Steam Headless web UI with its WebRTC public address set to the
# first IPv4 address of the interface the browser can reach. Browsers outside
# the LAN need the public address instead: set SHUI_WEBRTC_PUBLIC_IP, or
# SHUI_WEBRTC_PUBLIC_HOST (resolved at every start, so a dynamic address
# follows its DNS name), and forward UDP 8483 to this container. The web UI
# advertises a single address, so LAN browsers then need hairpin NAT.
ip=${SHUI_WEBRTC_PUBLIC_IP:-}
if [ -z "$ip" ] && [ -n "${SHUI_WEBRTC_PUBLIC_HOST:-}" ]; then
  ip=$(getent ahostsv4 "$SHUI_WEBRTC_PUBLIC_HOST" 2>/dev/null | sed -n 's/^\([0-9.]*\) .*/\1/p' | head -1)
fi
if [ -z "$ip" ]; then
  iface=${SHUI_WEBRTC_IFACE:-eth0}
  ip=$(ip -4 -o addr show dev "$iface" 2>/dev/null | sed -n 's/.* inet \([0-9.]*\)\/.*/\1/p' | head -1)
fi
if [ -n "$ip" ]; then
  exec /opt/steam-headless/shui/bin/shui-server -listen :8483 -webrtc-listen :8483 -webrtc-public-ip "$ip"
fi
exec /opt/steam-headless/shui/bin/shui-server -listen :8483 -webrtc-listen :8483
