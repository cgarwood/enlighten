# syntax=docker/dockerfile:1

# Enlighten server plus the built web app, in one image.
# Node runs the TypeScript sources directly (type stripping), so only the web app is built.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Compilers, in case a native module (better-sqlite3, freetype2, midi) has no prebuilt binary
# for this platform. Only the build stages carry them.
FROM base AS toolchain
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ libasound2-dev \
 && rm -rf /var/lib/apt/lists/*

FROM toolchain AS web
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @enlighten/web build

FROM toolchain AS server
COPY . .
RUN pnpm install --frozen-lockfile --prod --filter "@enlighten/server..."

FROM node:24-bookworm-slim AS runtime
# ALSA, for the MIDI driver's USB/OS port mode (network MIDI doesn't need it). ffmpeg, from
# Debian, for live video from capture devices (see "Live video" in the README).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libasound2 ffmpeg \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    ENLIGHTEN_DATA=/data \
    ENLIGHTEN_WEB_DIR=/app/apps/web/dist
WORKDIR /app
COPY --from=server /app /app
COPY --from=web /app/apps/web/dist /app/apps/web/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "packages/server/src/main.ts"]
