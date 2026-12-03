FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

USER node
EXPOSE 4001

HEALTHCHECK --interval=10s --timeout=3s --start-period=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-4001}/health || exit 1

CMD ["node", "src/server.mjs"]
