# Self-hosting NeonFlux

This guide is for first-time self-hosters who want a working bot from start to finish and experienced operators who want the environment map, production commands and operational guardrails in one place

## Architecture at a glance

NeonFlux has three parts connected by shared secrets:

| Part | Role | Required | Default runtime |
| --- | --- | --- | --- |
| Convex backend | Stores settings, schedules and queues, and serves live updates to the bot and dashboard | Yes | Convex Cloud (or self-hosted Convex) |
| Bot (`@neonflux/bot`) | Stays connected to Fluxer, handles commands and applies dashboard changes | Yes | GHCR Docker image (`ghcr.io/neontechspace/neonflux-bot`) or Node 26 process |
| Dashboard (`@neonflux/web`) | Browser settings UI, member role picker and advanced verification page | Optional | Cloudflare Workers, GHCR Docker image (`ghcr.io/neontechspace/neonflux-dashboard`) or Node 26 behind HTTPS |

The public marketing and docs site (`@neonflux/site`) is static HTML and is not required to run a bot

## Prerequisites

- Node.js `26.14.0` (exact development version in [the Node version file](../projects/.node-version), with `>=26.13.0 <27` supported in `package.json`) and pnpm 12 installed without Corepack
- A Fluxer application with a bot account and, when running the dashboard, OAuth credentials
- A Convex account and deployment (or a self-hosted Convex instance)
- For a public dashboard: An HTTPS origin (Cloudflare Workers or a reverse proxy) and optionally a Cloudflare Turnstile widget for advanced verification

## Step 1: Clone and verify the workspace

Run all pnpm commands from `projects/`:

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
pnpm install --frozen-lockfile
pnpm run doctor
```

`pnpm run doctor` confirms the Node pin, pnpm pin, lockfile and environment templates without credentials or network access

## Step 2: Generate required secrets

Generate independent random values for each secret (never reuse the Fluxer bot token or OAuth secret):

```sh
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

For optional encrypted server backups, also generate a 32-byte base64 key:

```sh
node -e 'console.log("NEONFLUX_BACKUP_KEY=" + crypto.randomBytes(32).toString("base64"))'
```

## Step 3: Configure and deploy the Convex backend

1. Create a Convex deployment and copy its deployment URL ending in `.convex.cloud` (not `.convex.site`)
2. Create a deploy key in Convex deployment settings, copy [the backend environment example](../projects/backend/.env.example) to `projects/backend/.env.local`, and set `CONVEX_DEPLOY_KEY` there only
3. Set these variables in the Convex dashboard (values in `.env.local` never reach deployed functions):

| Variable | Value | When required |
| --- | --- | --- |
| `NEONFLUX_BOT_API_SECRET` | 64-character hex secret from Step 2 (at least 32 characters, no outer spaces) | Always |
| `NEONFLUX_SERVER_ID` | Decimal Fluxer server ID | Single mode (default) |
| `NEONFLUX_SERVER_MODE` | `multi` (omit `NEONFLUX_SERVER_ID`) | Multi-server public bot only |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | 64-character hex key from Step 2 | Dashboard enabled |
| `FLUXER_CLIENT_ID` | Fluxer application ID | Dashboard enabled |
| `NEONFLUX_WEBSITE_URL` | Dashboard origin such as `http://localhost:3000` or `https://dashboard.example.com` (no path) | Dashboard enabled |

4. Deploy the backend functions from `projects/`:

```sh
# Development deployment key
pnpm run deploy:dev

# Production or staging deployment key
pnpm run deploy:prod
```

To run a dedicated staging deployment alongside dev and production, create a staging deployment with `pnpm --filter @neonflux/backend exec convex deployment create staging --type prod` (or a separate Convex project), generate its deploy key and deploy with `CONVEX_DEPLOY_KEY=<staging key> pnpm run deploy:prod`

> **Warning:** Never run `convex env set --from-file` on `backend/.env.local`, because that uploads `CONVEX_DEPLOY_KEY` into application environment variables

## Step 4: Configure and start the bot

1. Invite the bot to the server with the Fluxer authorization URL (replace `<application ID>`):

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

2. Copy [the bot environment example](../projects/bot/.env.example) to `projects/bot/.env` and fill in the required values:

| Variable | Value |
| --- | --- |
| `FLUXER_BOT_TOKEN` | Private bot token from the Fluxer application |
| `CONVEX_URL` | Deployment URL ending in `.convex.cloud` |
| `NEONFLUX_BOT_API_SECRET` | Exact same secret set in Convex in Step 3 |
| `NEONFLUX_CUSTOM_STATUS` | Optional status text (up to 128 characters) |
| `NEONFLUX_BACKUP_KEY` | Optional 32-byte base64 backup key from Step 2 |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | Optional local directory for warm structural cache snapshots (guilds, channels and roles only, never members, users, messages or voice states) |

Do not set `NEONFLUX_SERVER_ID`, `NEONFLUX_SERVER_MODE` or `NEONFLUX_WEBSITE_URL` in `bot/.env` when using a backend. The bot reads all three from Convex at startup, refuses to start if `NEONFLUX_SERVER_MODE` or `NEONFLUX_SERVER_ID` is set in its environment and never reads `NEONFLUX_WEBSITE_URL` from its environment

3. Build and start the bot from `projects/`:

```sh
pnpm --filter @neonflux/bot run build
pnpm run start
```

4. Send `!ping` in the server and confirm `Pong!`, then run `!health` and `!setup` in a staff channel

## Step 5: Run the optional dashboard

1. Register the OAuth callback URL in the Fluxer application settings:
   - Local: `http://localhost:3000/auth/fluxer/callback`
   - Production: `https://dashboard.example.com/auth/fluxer/callback`
2. Confirm `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL` are set in Convex, deploy the backend if changed, and restart the bot so it picks up the website origin
3. Copy [the web environment example](../projects/web/.env.example) to `projects/web/.env` and fill in `CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET` and optionally `TURNSTILE_SITE_KEY`
4. Start locally or build for production from `projects/`:

```sh
# Local development
pnpm run dev:web

# Cloudflare Workers production bundle (set CLOUDFLARE_WORKER_NAME=neonflux-dashboard-staging for a separate staging Worker)
pnpm --filter @neonflux/web run build:cloudflare

# Self-hosted Node production server behind an HTTPS reverse proxy
pnpm --filter @neonflux/web run build
pnpm --filter @neonflux/web run start
```

For Cloudflare Workers, set `CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=cloudflare`, `NEONFLUX_WEBSITE_URL` and optionally `TURNSTILE_SITE_KEY` as Worker secrets/variables, then deploy from `projects/web/` with `pnpm dlx wrangler deploy`. Set `CLOUDFLARE_WORKER_NAME` before `build:cloudflare` to deploy a separate staging Worker without touching production. For Node behind a reverse proxy, pass the original `Host` header, set `TRUST_PROXY=forwarded` with `X-Forwarded-Proto: https`, and set `NEONFLUX_WEBSITE_URL`

## Docker and GHCR deployment

Multi-arch container images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry:

- Bot: `ghcr.io/neontechspace/neonflux-bot:nightly` (or a Stable tag such as `:1000.0.0` / `:latest`)
- Dashboard (optional): `ghcr.io/neontechspace/neonflux-dashboard:nightly`

Copy [projects/docker-compose.example.yml](../projects/docker-compose.example.yml) to `projects/docker-compose.yml`, configure `projects/bot/.env` (and `projects/web/.env` if running the dashboard container), and start the stack:

```sh
# Bot only
docker compose up -d

# Bot and dashboard container behind an HTTPS reverse proxy
docker compose --profile dashboard up -d
```

On managed container hosts such as Railway, point the bot service at `ghcr.io/neontechspace/neonflux-bot:nightly` in a region co-located with the Convex deployment (for example Railway US East Virginia with Convex US East N. Virginia) and provide `FLUXER_BOT_TOKEN`, `CONVEX_URL`, `NEONFLUX_BOT_API_SECRET` and optionally `NEONFLUX_BACKUP_KEY` as service variables. To build images locally from the repository root:

```sh
docker build -f projects/bot/Dockerfile -t neonflux-bot projects
docker build -f projects/web/Dockerfile -t neonflux-dashboard projects
```

## Operator reference

### Environment ownership matrix

| Variable | Backend (Convex) | Bot (`bot/.env`) | Dashboard (`web/.env` or Worker) | Local CLI (`backend/.env.local`) |
| --- | --- | --- | --- | --- |
| `CONVEX_DEPLOY_KEY` | No | No | No | Yes |
| `CONVEX_URL` (`.convex.cloud`) | Built in | Yes | Yes | No |
| `NEONFLUX_BOT_API_SECRET` | Yes | Yes | No | No |
| `NEONFLUX_SERVER_MODE` / `NEONFLUX_SERVER_ID` | Yes | Never with backend | No | No |
| `NEONFLUX_WEBSITE_URL` | Yes | Never | Optional HSTS fallback | No |
| `FLUXER_CLIENT_ID` | Yes | No | Read from Convex | No |
| `FLUXER_CLIENT_SECRET` | No | No | Yes | No |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | Yes | No | No | No |
| `WEB_SESSION_SECRET` | No | No | Yes | No |
| `FLUXER_BOT_TOKEN` | No | Yes | No | No |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | No | Optional | No | No |
| `TRUST_PROXY` | No | No | `cloudflare` or `forwarded` | No |

### Production guardrails

- **Update order:** Deploy the Convex backend first, then rebuild and restart the bot and dashboard so schema and contract versions stay aligned
- **Convex cost cap:** Set `NEONFLUX_MONTHLY_CALL_BUDGET` in Convex so the built-in bill guard warns at 65% and pauses optional work at 90% before Convex hard limits stop moderation
- **Cloudflare edge rate limiting:** Add a Cloudflare WAF rate-limiting rule on `/auth/*` and `/api/*` so rate limits apply across Worker isolates
- **Single vs multi mode:** Single mode serves `NEONFLUX_SERVER_ID` and keeps data forever. Multi mode serves every server the bot joins and purges departed servers after 30 days
- **CI and contributor scaling:** `pnpm run check` scales worker concurrency automatically for host core count, with optional `NEONFLUX_CHECK_LANES`, `NEONFLUX_TEST_CONCURRENCY`, `NEONFLUX_LINT_THREADS` and `NEONFLUX_TSC_THREADS` overrides
- **Container images:** Published on GHCR as `ghcr.io/neontechspace/neonflux-bot` and `ghcr.io/neontechspace/neonflux-dashboard` (running as non-root UID 1000 and compatible with read-only root filesystems)

### Deep-dive documentation

- [Configure the backend](BACKEND.md): Full Convex schema, retention, optional services (YouTube, Twitch, X, Turnstile) and bill guard details
- [Run and develop the bot](BOT.md): Complete command reference, startup diagnostics and feature limits
- [Run the dashboard](WEB.md): Dashboard architecture, session lifecycle, Cloudflare Workers and reverse-proxy details
- [Technology choices](TECHNOLOGY.md): Version ownership, daily Convex call counts and workspace tooling constraints
