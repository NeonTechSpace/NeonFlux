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

RUN --mount=type=cache,id=pnpm-neonflux-web,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @neonflux/web...

COPY contracts/tsconfig.json ./contracts/
COPY contracts/src ./contracts/src
COPY backend/dashboard-contracts.d.ts backend/verification-contracts.d.ts ./backend/
COPY backend/convex/_generated ./backend/convex/_generated
COPY web/tsconfig.json web/vite.config.ts ./web/
COPY web/public ./web/public
COPY web/src ./web/src

RUN NITRO_PRESET=node-server pnpm --filter @neonflux/web exec vite build

FROM node:26.15.0-slim AS runtime

# The Node image can predate security updates for its Debian packages
RUN apt-get -o APT::Update::Error-Mode=any -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=builder /workspace/web/.output ./.output

LABEL org.opencontainers.image.source="https://github.com/NeonTechSpace/NeonFlux" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.title="NeonFlux Dashboard"

USER node

EXPOSE 3000

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/api/readyz`, { signal: AbortSignal.timeout(4000) }).then((r) => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"]

CMD ["node", ".output/server/index.mjs"]
