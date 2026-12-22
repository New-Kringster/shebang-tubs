FROM node:22-alpine
RUN apk add --no-cache iproute2 wireguard-tools-wg nftables fping
WORKDIR /opt/gateway
COPY package.json ./
COPY src/gateway*.ts src/hub-render.ts ./src/
COPY dist/shebang-mesh-linux-* /opt/client/
RUN case "$(uname -m)" in x86_64) arch=amd64;; aarch64) arch=arm64;; *) exit 1;; esac && cp /opt/client/shebang-mesh-linux-$arch /usr/bin/shebang-mesh && chmod +x /usr/bin/shebang-mesh
CMD ["node","src/gateway-agent.ts"]
