# Multi-stage production Dockerfile for Atlas Hybrid Canvas
# Builder 阶段同时打包前端静态产物（dist/）与预编译服务端单文件（dist-server/server.mjs），
# Runner 阶段仅保留生产依赖与预编译产物，无需 tsx、无需携带 src/ 源码树。
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
ARG VITE_BACKEND_WS_URL=
ARG VITE_FORCE_BACKEND_PROXY=false
ARG VITE_ENABLE_WEBRTC_P2P=false
ENV VITE_BACKEND_WS_URL=${VITE_BACKEND_WS_URL}
ENV VITE_FORCE_BACKEND_PROXY=${VITE_FORCE_BACKEND_PROXY}
ENV VITE_ENABLE_WEBRTC_P2P=${VITE_ENABLE_WEBRTC_P2P}
RUN npm run build && npm run build:server && npm run build:mcp

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV ATLAS_PORT=8787
ENV ATLAS_DATA_DIR=/data

RUN mkdir -p /app /data \
    && chown node:node /app /data

USER node
COPY --chown=node:node package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist-server ./dist-server
COPY --from=builder --chown=node:node /app/dist ./dist

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.ATLAS_PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-server/server.mjs"]
