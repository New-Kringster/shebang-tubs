FROM node:22-alpine
WORKDIR /opt/tubd
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY web ./web
COPY templates ./templates
COPY test/ui ./test/ui
EXPOSE 8080
CMD ["node", "test/ui/wording/server.ts"]
