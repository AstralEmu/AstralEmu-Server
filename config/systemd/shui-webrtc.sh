#!/bin/sh
# Start the Steam Headless web UI with its WebRTC public address set to the
# first IPv4 address of the interface the browser can reach.
iface=${SHUI_WEBRTC_IFACE:-eth0}
ip=$(ip -4 -o addr show dev "$iface" 2>/dev/null | sed -n 's/.* inet \([0-9.]*\)\/.*/\1/p' | head -1)
if [ -n "$ip" ]; then
  exec /opt/steam-headless/shui/bin/shui-server -listen :8483 -webrtc-listen :8483 -webrtc-public-ip "$ip"
fi
exec /opt/steam-headless/shui/bin/shui-server -listen :8483 -webrtc-listen :8483
