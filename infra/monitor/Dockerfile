FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

# Pre-create /data owned by node so mounted named volumes inherit writable permissions
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 3200

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3200/health || exit 1

CMD ["node", "src/index.mjs"]
