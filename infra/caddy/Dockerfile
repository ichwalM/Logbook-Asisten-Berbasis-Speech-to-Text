# Multi-stage Dockerfile for Caddy + built Admin Web static SPA
# Allows VM_MASTER, VM2, and docker-compose.local.yml to build and serve
# apps/admin_web without requiring Node.js on the host VM.
FROM node:24-alpine AS web-builder

WORKDIR /web
COPY apps/admin_web/package*.json ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY apps/admin_web/ ./
ARG VITE_USE_MOCK=false
ARG VITE_API_BASE_URL=
ENV VITE_USE_MOCK=${VITE_USE_MOCK}
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npm run build

FROM caddy:2.9-alpine

COPY --from=web-builder /web/dist /srv/admin_web
EXPOSE 8080 18080
