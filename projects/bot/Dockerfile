FROM node:26.15.0-slim AS builder

ARG PNPM_VERSION=12.23.0

ENV pnpm_config_store_dir=/root/.local/share/pnpm/store

WORKDIR /workspace

RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches ./patches
COPY backend/package.json ./backend/
COPY bot/package.json ./bot/
COPY contracts/package.json ./contracts/
COPY site/package.json ./site/
COPY web/package.json ./web/

RUN --mount=type=cache,id=pnpm-neonflux-bot,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @neonflux/bot...

COPY contracts/tsconfig.json contracts/tsconfig.build.json ./contracts/
COPY contracts/src ./contracts/src
COPY bot/tsconfig.json ./bot/
COPY bot/src ./bot/src

RUN --mount=type=cache,id=pnpm-neonflux-bot,target=/root/.local/share/pnpm/store \
    pnpm --filter @neonflux/bot exec tsc --project tsconfig.json \
    && pnpm --filter @neonflux/contracts exec tsc --project tsconfig.build.json \
    && node --input-type=module -e ' \
        import { readFileSync, writeFileSync } from "node:fs"; \
        const contractsPkg = JSON.parse(readFileSync("contracts/package.json", "utf8")); \
        contractsPkg.exports = { "./*": "./dist/*.js" }; \
        contractsPkg.files = ["dist"]; \
        writeFileSync("contracts/package.json", `${JSON.stringify(contractsPkg, null, 4)}\n`); \
        const botPkg = JSON.parse(readFileSync("bot/package.json", "utf8")); \
        botPkg.files = ["dist"]; \
        writeFileSync("bot/package.json", `${JSON.stringify(botPkg, null, 4)}\n`); \
    ' \
    && pnpm --filter @neonflux/bot deploy --prod --ignore-scripts /deploy/bot \
    && cd /deploy/bot \
    && node --input-type=module -e ' \
        const resolved = import.meta.resolve("@neonflux/contracts/service"); \
        if (!resolved.startsWith("file:///deploy/bot/node_modules/") || !resolved.endsWith(".js")) { \
            throw new Error(`Expected compiled JS inside /deploy/bot/node_modules, got ${resolved}`); \
        } \
        const service = await import("@neonflux/contracts/service"); \
        if (typeof service.parseOrigin !== "function") { \
            throw new Error("Compiled @neonflux/contracts/service is missing parseOrigin"); \
        } \
    '

FROM node:26.15.0-slim AS runtime

# The Node image can predate security updates for its Debian packages
RUN apt-get -o APT::Update::Error-Mode=any -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production

RUN install -d -o node -g node -m 0700 /var/cache/neonflux

COPY --from=builder /deploy/bot ./

LABEL org.opencontainers.image.source="https://github.com/NeonTechSpace/NeonFlux" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.title="NeonFlux Bot"

USER node

STOPSIGNAL SIGTERM

# Reports whether the bot is connected to Fluxer once NEONFLUX_HEALTH_PORT names a port. Without one there is nothing to ask, so it passes
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD [ "${NEONFLUX_HEALTH_PORT:-0}" = 0 ] || exec node -e 'fetch("http://127.0.0.1:" + process.env.NEONFLUX_HEALTH_PORT.trim() + "/readyz", { signal: AbortSignal.timeout(4000) }).then((r) => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'

# The bot holds little live data, but V8 lets its heap grow to several times that before it collects. This setting collects sooner,
# which about halves the memory in use for a little more CPU
CMD ["node", "--optimize-for-size", "dist/main.js"]
