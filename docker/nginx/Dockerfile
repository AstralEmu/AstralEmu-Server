# The front door of the stack. Its only job is routing and one access check:
# RomM keeps serving its own pages, untouched, and the WebRTC Moonlight
# bridge sits behind a RomM session.
ARG NGINX_BASE_IMAGE=nginx:alpine
FROM ${NGINX_BASE_IMAGE}

# The door runs on the host network: its own port, the bridge's bind address
# and the ports of the services it reaches are the only addresses to configure.
# The image's entrypoint renders this template with envsubst over the variables
# the environment defines (ASTRALEMU_HTTP_PORT, ROMM_PORT, MOONLIGHT_BIND_HOST,
# MOONLIGHT_BIND_PORT); nginx's own $names are left untouched, because only
# defined environment names are substituted. The defaults below are the ones
# the compose carries, so a template variable is never left unrendered.
ENV NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx \
    ASTRALEMU_HTTP_PORT=8081 \
    ROMM_PORT=8090 \
    MOONLIGHT_BIND_HOST=127.0.0.1 \
    MOONLIGHT_BIND_PORT=8095
COPY nginx.conf /etc/nginx/templates/nginx.conf.template
COPY 15-resolver.sh /docker-entrypoint.d/15-resolver.sh
COPY steam-button.js /usr/share/astralemu/steam-button.js
COPY astraloid.css /usr/share/astralemu/astraloid.css
COPY romm-nav.js /usr/share/astralemu/romm-nav.js
COPY door.js /usr/share/astralemu/door.js
COPY brand /usr/share/astralemu/brand
COPY shui-back.js /usr/share/astralemu/shui-back.js
COPY front.js steam-screen.js steam-screen.css steam-pad.js steam-menu.js steam-menu.css systems.json pads.json /usr/share/astralemu/
