"""The front door's addresses, checked against the services they name.

Measured on the live box on 2026-12-17: the door answered 502 on /steampage/
because its upstream named the bridge on port 8080 while the bridge listened
on 8095, and the bridge was bound on every interface although it trusts the
visitor name the door writes in X-Forwarded-User. Both are agreements between
files, so they are checked here instead of being found again in production.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONF = (ROOT / "docker/nginx/nginx.conf").read_text(encoding="utf-8")
COMPOSE = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")


def default(variable: str, text: str = COMPOSE) -> str:
    """The default compose gives a variable: ${NAME:-value}."""
    found = re.search(r"\$\{" + re.escape(variable) + r":-([^}]*)\}", text)
    assert found, "compose gives no default to " + variable
    return found.group(1)


def service(name: str) -> str:
    """One service block of the compose file, up to the next service."""
    start = COMPOSE.index("\n  " + name + ":\n") + 1
    rest = COMPOSE[start:]
    following = re.search(r"\n  [a-z][a-z0-9-]*:\n", rest[1:])
    return rest if following is None else rest[: following.start() + 1]


def upstreams(text: str) -> list[str]:
    """Every address handed to proxy_pass, directly or through a variable."""
    return re.findall(r"(?:proxy_pass|set \$\w+_up) +(\S+);", text)


def host(address: str) -> str:
    return re.sub(r"^https?://", "", address).split(":")[0].rstrip("/")


def resolved(address: str) -> str:
    """The address with every ${NAME} replaced by the default compose gives it."""
    return re.sub(r"\$\{(\w+)\}", lambda found: default(found.group(1)), address)


def test_every_upstream_is_a_literal_of_this_host() -> None:
    addresses = upstreams(CONF)
    assert addresses, "the door names no upstream"
    for address in addresses:
        if address.startswith("http://unix:"):
            continue
        if address.startswith("$"):
            continue
        assert host(resolved(address)) == "127.0.0.1", address
        # Once rendered, every upstream carries a real port: no ${NAME} survives.
        assert re.search(r":\d+(?:/\S*)?$", resolved(address)), address


def test_every_template_variable_renders_from_the_environment() -> None:
    # envsubst leaves an undefined ${NAME} in place: it would reach nginx as
    # the literal text instead of an address. Every variable of the template is
    # therefore either set by the image or defaulted by the compose.
    image = (ROOT / "docker/nginx/Dockerfile").read_text(encoding="utf-8")
    for name in set(re.findall(r"\$\{(\w+)\}", CONF)):
        assert re.search(r"\b" + name + r"=\S", image), name


def test_the_door_shares_the_network_of_the_loopback_upstreams() -> None:
    door = service("nginx")
    assert "network_mode: host" in door
    assert "\n    ports:" not in door, "host networking publishes the port by itself"
    assert "extra_hosts" not in door, "a literal address needs no host entry"


def test_the_door_reaches_the_bridge_on_the_address_the_bridge_binds() -> None:
    # The bridge trusts the visitor name the door writes: the door is its only
    # client, so both read the one bind address the compose gives the bridge.
    assert "http://${MOONLIGHT_BIND_HOST}:${MOONLIGHT_BIND_PORT}" in CONF
    bridge = service("moonlight")
    bind = re.search(r'BIND_ADDRESS: "([^"]+)"', bridge)
    assert bind, "the bridge binds no address"
    assert bind.group(1) == (
        "${MOONLIGHT_BIND_HOST:-" + default("MOONLIGHT_BIND_HOST") + "}:"
        "${MOONLIGHT_BIND_PORT:-" + default("MOONLIGHT_BIND_PORT") + "}"
    )
    for name in ("MOONLIGHT_BIND_HOST", "MOONLIGHT_BIND_PORT"):
        assert (name + ": ${" + name + ":-" + default(name) + "}") in service("nginx")


def test_the_bridge_is_not_published_on_the_lan() -> None:
    assert default("MOONLIGHT_BIND_HOST") == "127.0.0.1"
    assert "network_mode: host" in service("moonlight")


def test_the_door_listens_on_the_port_compose_hands_it() -> None:
    assert "listen ${ASTRALEMU_HTTP_PORT};" in CONF
    assert (
        "ASTRALEMU_HTTP_PORT: ${ASTRALEMU_HTTP_PORT:-"
        + default("ASTRALEMU_HTTP_PORT")
        + "}"
    ) in service("nginx")
    # A host-network service publishes nothing: the port is its own listen.
    assert re.search(r"\n    ports:", service("nginx")) is None


def test_the_door_reads_romm_on_its_published_port() -> None:
    assert "http://127.0.0.1:${ROMM_PORT}" in CONF
    published = re.search(r'"?\$\{ROMM_PORT:-([^}]*)\}', service("romm"))
    assert published, "RomM publishes no port"
    assert published.group(1) == default("ROMM_PORT")
    assert ("ROMM_PORT: ${ROMM_PORT:-" + default("ROMM_PORT") + "}") in service("nginx")


def test_the_raw_pages_are_folders_under_a_trailing_slash() -> None:
    # Their assets and API calls are relative URLs: without the slash the
    # browser resolves them at the site root, next to RomM.
    for page in ("steampage", "accesspage"):
        found = re.search(
            r"location = /" + page + r" \{\s*return 301 /" + page + r"/;\s*\}",
            CONF,
        )
        assert found, page


def test_the_raw_pages_may_only_be_framed_by_this_origin() -> None:
    for page in ("steampage", "accesspage"):
        block = re.search(
            r"location /" + page + r"/ \{(.*?)\n        \}", CONF, re.DOTALL
        )
        assert block, page
        assert "js_header_filter door.framing;" in block.group(1), page


def test_the_gaming_app_is_named_the_same_on_both_sides() -> None:
    # sunshine-apps names the Sunshine application from its environment, and
    # the Steam screen looks the application up by that name: one value, read
    # by both services.
    value = (
        "SUNSHINE_GAMING_APP: ${SUNSHINE_GAMING_APP:-"
        + default("SUNSHINE_GAMING_APP")
        + "}"
    )
    assert value in service("steam-headless")
    assert value in service("nginx")


def test_a_missing_session_is_redirected_from_every_gated_page() -> None:
    # The gate answers 403 (RomM's 401 is translated), so error_page must name
    # 403: a 401 there never matches and the visitor gets a bare refusal.
    gated = [
        block
        for block in re.findall(r"location [^{]+\{(.*?)\n        \}", CONF, re.DOTALL)
        if "auth_request /_romm_auth;" in block
    ]
    assert gated, "no gated location found"
    for block in gated:
        assert "error_page 403" in block, block
        assert "error_page 401" not in block, block


def test_the_emulator_options_are_filed_under_the_romm_account() -> None:
    block = re.search(
        r"location = /_astralemu/settings \{(.*?)\n        \}", CONF, re.DOTALL
    )
    assert block
    assert "auth_request /_romm_account;" in block.group(1)
    assert "proxy_set_header X-Astralemu-Account $astralemu_account;" in block.group(1)
