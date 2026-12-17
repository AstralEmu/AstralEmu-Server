#!/bin/sh
# The door resolves its upstreams (romm, moonlight) per request, through the
# DNS server of the network the container runs in: Docker's embedded resolver
# (127.0.0.11) or Podman's (the network gateway). Read it from resolv.conf at
# start instead of naming one runtime.
set -eu
ns=$(awk '$1 == "nameserver" { print $2; exit }' /etc/resolv.conf)
[ -n "$ns" ] || { echo "15-resolver: no nameserver in /etc/resolv.conf" >&2; exit 1; }
case $ns in *:*) ns="[$ns]" ;; esac
printf 'resolver %s valid=30s ipv6=off;\n' "$ns" > /etc/nginx/resolver.conf
