FROM node:22-alpine
# docker CLI + compose + buildx to drive the host's Docker; 7-Zip for tub zips and snapshots; git for history and GitHub.
RUN apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx 7zip git
WORKDIR /opt/tubd
COPY package.json package-lock.json ./
# Only the icons of the icon library are needed (Lucide, ISC licence).
RUN npm ci --omit=dev \
 && mv node_modules/lucide-static/icons ./icons \
 && cp node_modules/lucide-static/LICENSE ./icons/LICENSE \
 && rm -rf node_modules/lucide-static
COPY src ./src
# `docker compose exec tubd recover` prints a recovery code (forgot password).
RUN printf '#!/bin/sh\nexec node /opt/tubd/src/recover.ts "$@"\n' > /usr/local/bin/recover && chmod +x /usr/local/bin/recover
COPY web ./web
COPY --from=guide . ./guide
EXPOSE 7070
CMD ["node", "src/main.ts"]
