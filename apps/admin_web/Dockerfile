# Multi-stage Dockerfile for Admin Dashboard static SPA
# Produces static bundle in /app/dist (compatible with Caddy or standalone nginx serve)

FROM node:24-alpine AS builder
WORKDIR /app

ARG VITE_API_BASE_URL=""
ARG VITE_USE_MOCK="false"
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
ENV VITE_USE_MOCK=${VITE_USE_MOCK}

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM caddy:2-alpine AS runtime
COPY --from=builder /app/dist /srv/admin_web
RUN printf ':80 {\n  root * /srv/admin_web\n  encode zstd gzip\n  try_files {path} /index.html\n  file_server\n}\n' > /etc/caddy/Caddyfile
EXPOSE 80
