# The benchmark's agent: Claude Code and the everyday tools an agent on a
# laptop has (git, curl, python, zip), as an unprivileged user. No Docker
# socket and nothing of the host but /work, so it can only reach the target
# the way any agent would: over the network.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates python3 zip unzip jq \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code
USER node
ENV HOME=/home/node
WORKDIR /work
