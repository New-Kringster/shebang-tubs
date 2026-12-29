# shebang-mesh, the mesh's client (mesh/client), for every system the instance's own mesh head hands it out to.
FROM golang:1.27-alpine AS meshclient
WORKDIR /src
COPY --from=mesh client/go.mod client/go.sum ./
RUN go mod download
COPY --from=mesh client/ ./
RUN set -e; for t in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do \
      os=${t%/*}; arch=${t#*/}; ext=; [ "$os" = windows ] && ext=.exe; \
      CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w" -o /out/shebang-mesh-$os-$arch$ext .; \
    done

# The shebang-tubs command line tool with its guide and starters, packed as npm would publish it; tubd serves it at
# /cli/<version>.tgz so agents run the copy that matches this instance (src/cli-package.ts).
FROM node:22-alpine AS clipack
WORKDIR /src
COPY --from=cli . ./cli
COPY --from=guide . ./guide
COPY --from=starters . ./starters
RUN mkdir -p /out && cd cli && rm -rf node_modules test && npm pack --pack-destination /out && ls /out

# workerd (Cloudflare Workers' runtime, Apache-2.0) and esbuild (MIT) for sites (src/sites.ts).
# workerd needs glibc, so it doesn't run here: tubd builds shebang-tubs/sites from these on a small Debian when a site needs it.
# Keep the versions in step with WORKERD_VERSION and ESBUILD_VERSION in src/sites.ts.
FROM node:22-alpine AS sitesbin
WORKDIR /src
RUN set -e; npm i --silent --no-save workerd@1.20261209.1 esbuild@0.28.2; mkdir -p /out; \
  cp node_modules/@cloudflare/workerd-linux-*/bin/workerd /out/workerd; \
  cp node_modules/@esbuild/linux-*/bin/esbuild /out/esbuild; \
  if [ -f node_modules/workerd/LICENSE ]; then cp node_modules/workerd/LICENSE /out/LICENSE-workerd; \
  else echo 'workerd: Apache-2.0, https://github.com/cloudflare/workerd/blob/main/LICENSE' > /out/LICENSE-workerd; fi; \
  cp node_modules/esbuild/LICENSE.md /out/LICENSE-esbuild; \
  /out/esbuild --version

# tubd with everything but the site runtime and the mesh's clients: what `slim` and the whole image have in common.
FROM node:22-alpine AS base
# docker CLI + compose + buildx to drive the host's Docker; 7-Zip for tub zips and snapshots; git for history and GitHub;
# ssh-keygen to sign agents' SSH certificates (src/ssh.ts).
RUN apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx 7zip git openssh-keygen
# Railpack plans apps that arrive without a Dockerfile or compose file (build packs).
# Keep its version in step with RAILPACK_VERSION in src/buildpacks.ts.
ARG TARGETARCH
RUN set -e; v=0.45.0; \
  case "${TARGETARCH:-amd64}" in \
    amd64) a=x86_64; sum=532518acd96b20b2589c91f64e55864a2db1920731b92baa78db3f23e5055fa2 ;; \
    arm64) a=arm64; sum=83648f113ad80d698c2074adbd3bc1766e5482f1a0ce95bb9b0ea5a54d56aa4d ;; \
    *) echo "no railpack for $TARGETARCH"; exit 1 ;; \
  esac; \
  wget -qO /tmp/railpack.tgz "https://github.com/railwayapp/railpack/releases/download/v$v/railpack-v$v-$a-unknown-linux-musl.tar.gz"; \
  echo "$sum  /tmp/railpack.tgz" | sha256sum -c -; \
  tar -xzf /tmp/railpack.tgz -C /usr/local/bin railpack; rm /tmp/railpack.tgz; railpack --version
WORKDIR /opt/tubd
COPY package.json package-lock.json ./
# Only the icons of the icon library are needed (Lucide, ISC licence).
RUN npm ci --omit=dev \
 && mv node_modules/lucide-static/icons ./icons \
 && cp node_modules/lucide-static/LICENSE ./icons/LICENSE \
 && rm -rf node_modules/lucide-static
COPY src ./src
# App templates, converted from Coolify's (Apache-2.0; see templates/NOTICE).
COPY templates ./templates
# `docker compose exec tubd recover` prints a recovery code (forgot password).
RUN printf '#!/bin/sh\nexec node /opt/tubd/src/recover.ts "$@"\n' > /usr/local/bin/recover && chmod +x /usr/local/bin/recover
COPY web ./web
COPY --from=guide . ./guide
COPY --from=clipack /out ./cli
# The mesh hub (the repository's mesh/), beside tubd as in the repository: tubd imports ../../mesh/src.
COPY --from=mesh package.json agent.Dockerfile gateway.Dockerfile /opt/mesh/
COPY --from=mesh src /opt/mesh/src
EXPOSE 7070
CMD ["node", "src/main.ts"]

# `--target slim`: tubd downloads the site runtime and the mesh's images and clients by itself (src/parts/slim.ts).
# Only this image has a build.json.
FROM base AS slim
RUN node -e 'const { version } = require("./package.json"); console.log(JSON.stringify({ version, channel: version.includes("-nightly.") ? "nightly" : "stable" }))' > build.json \
 && cat build.json

# The whole image, which downloads nothing. It stays last: a build without a target makes this one.
FROM base
COPY --from=sitesbin /out /opt/sites
COPY --from=meshclient /out /opt/mesh/dist
