# syntax=docker/dockerfile:1.7
#
# Bee Flow Nextcloud connector — Docker image.
#
# BuildKit only evaluates the selected web stage. Keep the standard
# runtime and its HaRP privilege drop identical for both builds.
ARG BEEFLOW_SLIM_IMAGE=0

# The public connector mirror records the Bee Flow commit it came from.
# Local builds from the source tree can pass BEEFLOW_SOURCE_REF explicitly.

FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS frontend-source
RUN apk add --no-cache git
ARG BEEFLOW_SOURCE_REF=
WORKDIR /source
RUN --mount=type=bind,target=/connector,ro \
    set -eu; \
    revision="$BEEFLOW_SOURCE_REF"; \
    if [ -f /connector/BEEFLOW_SOURCE_COMMIT ]; then \
        revision="$(cat /connector/BEEFLOW_SOURCE_COMMIT)"; \
    fi; \
    revision="${revision:-main}"; \
    git init -q .; \
    git fetch --depth=1 https://github.com/Bee-Flow/Bee-Flow.git "$revision"; \
    git checkout -q FETCH_HEAD

FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS spa-build
WORKDIR /source/agent-hub
COPY --from=frontend-source /source/agent-hub/package*.json ./
RUN npm ci --no-audit --no-fund
COPY --from=frontend-source /source/agent-hub/ ./
COPY --from=frontend-source /source/hub-module-sdk/ /source/hub-module-sdk/
COPY --from=frontend-source /source/tsconfig.base.json /source/tsconfig.base.json
ARG APP_ID=bee_flow
ENV VITE_API_URL=/index.php/apps/app_api/proxy/${APP_ID}
RUN npm run build -- --base="${VITE_API_URL}/"

FROM spa-build AS web-0
FROM scratch AS web-1
WORKDIR /source/agent-hub/dist
FROM web-${BEEFLOW_SLIM_IMAGE} AS web-content

# Rebuild the HaRP-compatible 0.61.1 client with patched dependencies.
# The source commit and module versions are fixed; the wire protocol stays 0.61.1.
FROM golang:1.27.3-alpine@sha256:d200d2dd76b03a99b52651fd1325aff7dcd35422c35c01bac56571b0507f3deb AS frp-build
RUN apk add --no-cache git
WORKDIR /src
RUN git init -q . \
    && git remote add origin https://github.com/fatedier/frp.git \
    && git fetch --depth=1 origin 2a7aa69890690229f9c0e67e1d360ee094a56c84 \
    && git checkout -q FETCH_HEAD \
    && go get github.com/go-jose/go-jose/v4@v4.1.4 github.com/quic-go/quic-go@v0.49.1 \
        golang.org/x/crypto@v0.55.0 golang.org/x/net@v0.57.0 golang.org/x/oauth2@v0.27.0 \
    && go mod tidy \
    && CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/frpc ./cmd/frpc

# ── Stage 2: connector runtime ────────────────────────────────
FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime
# OS_PATCH_DATE (YYYY-MM-DD) is the cache key of the OS upgrade: the pinned base digest
# and this instruction never change, so without it a cached layer would keep serving
# packages with fixed CVEs. CI passes the build date, so the layer is refreshed daily.
ARG OS_PATCH_DATE=""
RUN echo "os patch ${OS_PATCH_DATE}" && apk upgrade --no-cache
WORKDIR /app

# Connector source is the build context. Paths are relative to the connector
# repo root (post-split layout): no `nextcloud-connector/` prefix needed.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund \
    # lucide-static ships 48 MB, of which we need only `icons/` (8 MB) — the
    # per-icon SVGs served as Nextcloud top-menu icons for published Studio
    # apps (src/studioAppMenus.js). The webfonts, the bundled dist/ and the
    # sprite are dead weight in this image.
    && rm -rf node_modules/lucide-static/font \
              node_modules/lucide-static/dist \
              node_modules/lucide-static/sprite.svg \
              node_modules/lucide-static/icon-nodes.json \
              node_modules/lucide-static/tags.json \
    && rm -rf /usr/local/lib/node_modules/npm /opt/yarn* \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY src ./src
COPY appinfo ./appinfo
# Translations: the connector reads l10n/<lang>.json for its own messages (Talk
# replies, Assistant task errors). Nextcloud gets the same folder from the App
# Store tarball for the menu labels and the settings form.
COPY l10n ./l10n
COPY img/app.svg img/app-dark.svg ./img/
COPY --from=web-content /source/agent-hub/dist ./public
ARG BEEFLOW_SLIM_IMAGE
ENV BEEFLOW_SLIM_IMAGE=${BEEFLOW_SLIM_IMAGE}
# A restrictive checkout umask must not prevent the unprivileged process
# from reading packaged code, translations or static assets.
RUN chmod -R a+rX ./package.json ./src ./appinfo ./l10n ./img ./public \
    && case "$BEEFLOW_SLIM_IMAGE" in 0) test -s ./public/index.html ;; 1) test ! -f ./public/index.html ;; *) exit 1 ;; esac

# HaRP integration: install the runtime deps. ca-certificates is needed for
# update-ca-certificates (harp-start.sh folds any CA HaRP drops into the trust
# store on first start); bash for the entrypoint; curl for the healthcheck
# (busybox wget can't probe a unix socket, which HaRP mode requires). The
# canonical HaRP ExApp pattern runs as root because HaRP writes into
# /usr/local/share/ca-certificates, /etc/ssl/certs, and /certs/frp on first
# start — paths that are root-owned, so the image user stays root for those
# steps. harp-start.sh then runs the connector and frpc as the unprivileged
# `node` user through su-exec (frpc gets its own copy of the HaRP certificates).
RUN apk add --no-cache bash curl ca-certificates tar su-exec

# The patched binary keeps the protocol expected by Nextcloud HaRP.
COPY --from=frp-build /out/frpc /usr/local/bin/frpc
RUN frpc --version

COPY scripts/harp-start.sh /start.sh
RUN chmod +x /start.sh

# AppAPI injects APP_PORT; we default to 8080 for local dev.
EXPOSE 8080

# Healthcheck mirrors the /heartbeat contract Nextcloud uses. Under HaRP the
# app binds ONLY the unix socket /tmp/exapp.sock (no TCP listener), so probe
# the socket there; otherwise probe the TCP port. curl (installed above)
# supports --unix-socket; busybox wget does not. Shell form so the `if` runs
# via /bin/sh -c with $HP_SHARED_KEY (injected by HaRP) visible at runtime.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD if [ -n "$HP_SHARED_KEY" ]; then \
            curl -fsS --unix-socket /tmp/exapp.sock http://localhost/heartbeat || exit 1; \
        else \
            curl -fsS "http://127.0.0.1:${APP_PORT:-8080}/heartbeat" || exit 1; \
        fi

ENTRYPOINT ["/start.sh"]
CMD ["node", "src/server.js"]
