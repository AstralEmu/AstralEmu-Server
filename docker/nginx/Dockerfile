# The front door of the stack. Its only job is routing and one access check:
# RomM keeps serving its own pages, untouched, and the WebRTC Moonlight
# bridge sits behind a RomM session.
ARG NGINX_BASE_IMAGE=nginx:alpine
FROM ${NGINX_BASE_IMAGE}

COPY nginx.conf /etc/nginx/nginx.conf
COPY steam-button.js /usr/share/astralemu/steam-button.js
COPY astraloid.css /usr/share/astralemu/astraloid.css
