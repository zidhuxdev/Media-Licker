FROM node:22-bookworm-slim AS bgutil-builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/bgutil-src
RUN curl -fsSL https://github.com/Brainicism/bgutil-ytdlp-pot-provider/archive/refs/tags/2.0.2.tar.gz \
  | tar -xz --strip-components=1

WORKDIR /tmp/bgutil-src/server
RUN npm ci --no-audit --no-fund && npx tsc && npm prune --omit=dev

FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m pip install -U --no-cache-dir --break-system-packages "yt-dlp[default,curl-cffi]" bgutil-ytdlp-pot-provider==2.0.2

COPY --from=bgutil-builder /tmp/bgutil-src/server/node_modules /opt/bgutil/node_modules
COPY --from=bgutil-builder /tmp/bgutil-src/server/build /opt/bgutil/build
COPY --from=bgutil-builder /tmp/bgutil-src/server/package.json /opt/bgutil/package.json

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production
ENV PORT=8080
ENV SERVE_STATIC_WEB=false

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'curl -fsS http://127.0.0.1:${PORT:-8080}/health || exit 1'

USER node

CMD ["node", "src/index.js"]
