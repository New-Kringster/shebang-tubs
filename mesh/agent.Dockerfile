# The mesh hub's agent (src/hub-agent.ts): applies services' WireGuard peers and
# nftables ruleset in this container's own network namespace, and reports flows.
# Run with NET_ADMIN and the sysctls in deploy/hub-lab/compose.yaml.
FROM node:22-alpine
RUN apk add --no-cache wireguard-tools-wg nftables conntrack-tools iproute2 fping
WORKDIR /opt/shebang-hub
COPY package.json ./
COPY src/hub-agent.ts src/hub-render.ts ./src/
VOLUME /var/lib/shebang-hub
CMD ["node", "src/hub-agent.ts"]
