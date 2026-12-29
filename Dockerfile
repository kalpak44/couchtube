# Web apps: the TV app, and the phone and desktop app, which shares the TV
# app's API, state and format modules from web/src.
FROM node:26.15.1-alpine AS web
WORKDIR /src
COPY web/package.json web/package-lock.json web/
COPY webapp/package.json webapp/package-lock.json webapp/
RUN cd web && npm ci --no-audit --no-fund \
 && cd ../webapp && npm ci --no-audit --no-fund
COPY web/ web/
COPY webapp/ webapp/
RUN cd web && npm run build \
 && cd ../webapp && npm run build

# Server: one static binary, standard library only.
FROM golang:1.27.5-alpine AS server
WORKDIR /src
COPY server/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /couchtube .

# yt-dlp is verified against its release checksums; the server updates it at
# runtime, because YouTube changes break older releases within weeks.
FROM alpine:3.25 AS ytdlp
ARG YTDLP_VERSION=2026.12.12
RUN apk add --no-cache curl \
 && base="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}" \
 && curl -fsSLo /yt-dlp "$base/yt-dlp" \
 && curl -fsSLo /SHA2-256SUMS "$base/SHA2-256SUMS" \
 && cd / && grep ' yt-dlp$' SHA2-256SUMS | sha256sum -c - \
 && chmod 755 /yt-dlp

# yt-dlp needs a JavaScript runtime to solve YouTube's player challenges.
FROM denoland/deno:bin-2.9.10 AS deno

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 1000 --create-home app \
 && mkdir -p /data /opt/yt-dlp \
 && chown app:app /data /opt/yt-dlp
COPY --from=deno /deno /usr/local/bin/deno
# Owned by the app user so the runtime update can replace it.
COPY --from=ytdlp --chown=app:app /yt-dlp /opt/yt-dlp/yt-dlp
COPY --from=server /couchtube /app/couchtube
COPY --from=web /src/web/dist /app/web
COPY --from=web /src/webapp/dist /app/webapp

ENV LISTEN_ADDR=:8080 \
    DATA_DIR=/data \
    WEB_DIR=/app/web \
    YTDLP_PATH=/opt/yt-dlp/yt-dlp \
    DENO_DIR=/data/cache/deno

USER app
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/app/couchtube", "healthcheck"]
ENTRYPOINT ["/app/couchtube"]
