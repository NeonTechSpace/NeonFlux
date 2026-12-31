FROM node:26.15.0-slim AS dependencies

ARG PNPM_VERSION=12.23.0

ENV pnpm_config_store_dir=/root/.local/share/pnpm/store

WORKDIR /workspace

# Every build loads the layers of this stage from the build cache, so what npm and pnpm keep for later installs stays out of them
RUN --mount=type=cache,id=npm-neonflux-bot,target=/root/.npm \
    npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches ./patches
COPY backend/package.json ./backend/
COPY bot/package.json ./bot/
COPY contracts/package.json ./contracts/
COPY site/package.json ./site/
COPY web/package.json ./web/

# pnpm always installs the workspace's own lint and typecheck tools too, which no build uses and which outweigh everything else
RUN --mount=type=cache,id=pnpm-neonflux-bot,target=/root/.local/share/pnpm/store \
    --mount=type=cache,id=pnpm-metadata-neonflux-bot,target=/root/.cache/pnpm \
    pnpm install --frozen-lockfile --filter @neonflux/bot... \
    && rm -rf node_modules/.pnpm/@effect+tsgo* node_modules/.pnpm/oxlint* node_modules/.pnpm/@oxlint*

# The packages the bot runs with. They depend only on the manifests, so their layer stays the same until a dependency changes,
# and neither a build nor an update of a running bot transfers them again. The compiled code joins them in the last stage
FROM dependencies AS production

RUN --mount=type=cache,id=pnpm-neonflux-bot,target=/root/.local/share/pnpm/store \
    --mount=type=cache,id=pnpm-metadata-neonflux-bot,target=/root/.cache/pnpm \
    node --input-type=module -e ' \
        import { readFileSync, writeFileSync } from "node:fs"; \
        const contractsPkg = JSON.parse(readFileSync("contracts/package.json", "utf8")); \
        contractsPkg.exports = { "./*": "./dist/*.js" }; \
        contractsPkg.files = ["dist"]; \
        writeFileSync("contracts/package.json", `${JSON.stringify(contractsPkg, null, 4)}\n`); \
        const botPkg = JSON.parse(readFileSync("bot/package.json", "utf8")); \
        botPkg.files = ["dist"]; \
        writeFileSync("bot/package.json", `${JSON.stringify(botPkg, null, 4)}\n`); \
    ' \
    && pnpm --filter @neonflux/bot deploy --prod --ignore-scripts /deploy/bot

FROM dependencies AS builder

COPY contracts/tsconfig.json contracts/tsconfig.build.json ./contracts/
COPY contracts/src ./contracts/src
COPY bot/tsconfig.json ./bot/
COPY bot/src ./bot/src

# CI checks the types of the same commit before an image is published, so this only writes the JavaScript
RUN bot/node_modules/.bin/tsc --project bot/tsconfig.json --noCheck \
    && contracts/node_modules/.bin/tsc --project contracts/tsconfig.build.json --noCheck

FROM node:26.15.0-slim AS runtime-dependencies

WORKDIR /app

COPY --from=production /deploy/bot ./

FROM runtime-dependencies AS runtime

# The Node image can predate security updates for its Debian packages
RUN apt-get -o APT::Update::Error-Mode=any -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

RUN install -d -o node -g node -m 0700 /var/cache/neonflux

COPY --from=builder /workspace/bot/dist ./dist
COPY --from=builder /workspace/contracts/dist ./node_modules/@neonflux/contracts/dist

RUN node --input-type=module -e ' \
        const resolved = import.meta.resolve("@neonflux/contracts/service"); \
        if (!resolved.startsWith("file:///app/node_modules/") || !resolved.endsWith(".js")) { \
            throw new Error(`Expected compiled JS inside /app/node_modules, got ${resolved}`); \
        } \
        const service = await import("@neonflux/contracts/service"); \
        if (typeof service.parseOrigin !== "function") { \
            throw new Error("Compiled @neonflux/contracts/service is missing parseOrigin"); \
        } \
    '

LABEL org.opencontainers.image.source="https://github.com/NeonTechSpace/NeonFlux" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.title="NeonFlux Bot"

# The commit this image was built from, which the bot names in the dashboard's problem report. A Stable is a nightly's image
# under another tag, so the image cannot know its version
ARG NEONFLUX_COMMIT=
ENV NEONFLUX_COMMIT=${NEONFLUX_COMMIT}

USER node

STOPSIGNAL SIGTERM

# Reports whether the bot is connected to Fluxer once NEONFLUX_HEALTH_PORT names a port. Without one there is nothing to ask, so it passes
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD [ "${NEONFLUX_HEALTH_PORT:-0}" = 0 ] || exec node -e 'fetch("http://127.0.0.1:" + process.env.NEONFLUX_HEALTH_PORT.trim() + "/readyz", { signal: AbortSignal.timeout(4000) }).then((r) => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'

# The bot holds little live data, but V8 lets its heap grow to several times that before it collects. This setting collects sooner,
# which about halves the memory in use for a little more CPU
CMD ["node", "--optimize-for-size", "dist/main.js"]
