# The front door of the stack. Its only job is routing and one access check:
# RomM keeps serving its own pages, untouched, and the WebRTC Moonlight
# bridge sits behind a RomM session.
ARG NGINX_BASE_IMAGE=nginx:alpine
FROM ${NGINX_BASE_IMAGE}

COPY nginx.conf /etc/nginx/nginx.conf
COPY 15-resolver.sh /docker-entrypoint.d/15-resolver.sh
COPY steam-button.js /usr/share/astralemu/steam-button.js
COPY astraloid.css /usr/share/astralemu/astraloid.css
COPY romm-nav.js /usr/share/astralemu/romm-nav.js
COPY door.js /usr/share/astralemu/door.js
COPY brand /usr/share/astralemu/brand
COPY shui-back.js /usr/share/astralemu/shui-back.js
COPY front.js steam-screen.js steam-screen.css /usr/share/astralemu/
