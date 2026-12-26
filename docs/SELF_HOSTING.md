# Self-hosting NeonFlux

This guide is for first-time self-hosters who want a working NeonFlux bot from start to finish and experienced operators who want the environment map, production commands and operational guardrails in one place

## What each piece does

No prior Docker, Portainer, Convex, Railway or Cloudflare background is assumed:

| Piece | What it does | Required | Runtime |
| --- | --- | --- | --- |
| Fluxer application and bot token | The bot's account in Fluxer and the private password that signs the bot in | Yes | Created in Fluxer developer settings |
| Convex backend | Database and server-side functions storing settings, moderation cases, schedules and queues with live updates. No NeonFlux backend container exists: NeonFlux pushes `projects/backend/convex/` to Convex with `pnpm run deploy:prod` | Yes | Self-hosted Convex (`ghcr.io/get-convex/convex-backend:latest` and `ghcr.io/get-convex/convex-dashboard:latest`) or Convex Cloud |
| Bot (`@neonflux/bot`) | Always-on process connected to Fluxer that answers commands and applies dashboard changes | Yes | `ghcr.io/neontechspace/neonflux-bot:nightly` (non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`, `/var/cache/neonflux`, no HTTP port) or Node.js 26 |
| Dashboard (`@neonflux/web`) | Browser settings UI, member role picker and the web check of verification | Optional (chat commands work without it, except verification) | `ghcr.io/neontechspace/neonflux-dashboard:nightly` (port `3000`, `HOST=0.0.0.0`, `PORT=3000`, read-only rootfs with `tmpfs: [/tmp]`), Cloudflare Workers or Node.js 26 behind HTTPS |
| Public site (`@neonflux/site`) | Static marketing homepage and documentation pages | No | Not needed to run a bot |

## Which route to pick

| Route | Where each piece runs | Best fit | Detailed public walkthrough |
| --- | --- | --- | --- |
| [Route 1: Docker Compose](#route-1-docker-compose-with-self-hosted-convex) | Self-hosted Convex, bot and optional dashboard on one VPS, home server or local computer with prebuilt GHCR images | Full self-hosting on private hardware using terminal commands | [Docker Compose guide](../projects/site/content/docs/nightly/self-hosting/docker-compose.md) |
| [Route 2: Portainer Stacks](#route-2-portainer-stacks-with-self-hosted-convex) | Self-hosted Convex and GHCR containers managed inside a browser through Portainer | Full self-hosting with a web interface for stacks, logs and variables | [Portainer guide](../projects/site/content/docs/nightly/self-hosting/portainer.md) |
| [Route 3: Managed cloud](#route-3-managed-cloud-convex-cloud-railway-and-cloudflare-workers) | Convex Cloud for the backend, Railway for the bot container and optional Cloudflare Workers for the dashboard | Hosting without managing a Linux server, Docker host or reverse proxy | [Managed cloud guide](../projects/site/content/docs/nightly/self-hosting/managed-cloud.md) |
| [Source checkout](#source-checkout-and-local-development) | Built and run directly with Node.js 26 and pnpm 12 | Contributors, local testing or custom builds | [Overview](../projects/site/content/docs/nightly/self-hosting/overview.md) |

## Rules to know before starting

- **Container image tags today:** Only `:nightly` (and commit tags `:sha-<7>`) are published on GHCR right now. `:latest` and versioned Stable tags such as `:1000.0.0` publish once Stable releases begin. From then on `:nightly` [moves by itself](RELEASING.md#automatic-nightlies), up to twice a day, and older nightlies with their commit tags are removed. A deployment that updates itself should follow `:latest`, because the database functions have to be deployed [from the image's commit](#code-that-fits-the-image) first
- **Backend owns server scope and website origin:** `NEONFLUX_SERVER_ID`, `NEONFLUX_SERVER_MODE`, `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY` live only in Convex. The bot reads them at startup and exits with code 1 if `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` is set in the bot environment
- **`CONVEX_URL` address rule:** `parseOrigin()` in [service.ts](../projects/contracts/src/service.ts) permits only `https://...` or loopback `http://127.0.0.1:...` and `http://localhost:...`. Plain container names such as `http://convex-backend:3210` stop the bot with exit code 1. For local or bot-only Docker setups with no domain, attach `bot` with `network_mode: "service:convex-backend"` and `CONVEX_URL=http://127.0.0.1:3210`. For a public VPS with a domain and optional dashboard, put Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel with HTTPS and WebSockets in front of `:3210` (`https://convex.example.com`) and `:3000` (`https://dashboard.example.com`, forwarding `Host` and `X-Forwarded-Proto: https`) and set `CONVEX_URL=https://convex.example.com` everywhere
- **Fluxer invite link:** Replace `<application ID>` and invite the bot to the target server before starting it:

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

### Code that fits the image

The database code has to come from the commit the bot image was built from. A newer database can answer in a way the older bot does not know, and the bot then stops with a message about different versions. The image names its commit in the label `org.opencontainers.image.revision`, so this runs in `projects/` before the first `pnpm run deploy:prod` and before each one of an update:

```sh
docker pull ghcr.io/neontechspace/neonflux-bot:nightly
git fetch origin
git checkout "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' ghcr.io/neontechspace/neonflux-bot:nightly)"
```

## Generate private secrets

Create independent random secrets once with either OpenSSL or Node.js, and keep them in a private password manager (never reuse the Fluxer bot token, OAuth client secret or Convex keys):

```sh
# With OpenSSL (Linux and macOS)
echo "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)"
echo "NEONFLUX_SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "WEB_SESSION_SECRET=$(openssl rand -hex 32)"
```

```sh
# Or with Node.js (Linux, macOS and Windows)
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

`NEONFLUX_SESSION_ENCRYPTION_KEY` and `WEB_SESSION_SECRET` are required only when running the optional dashboard. For optional encrypted server backups, also generate a 32-byte base64 key with `openssl rand -base64 32` or `node -e 'console.log("NEONFLUX_BACKUP_KEY=" + crypto.randomBytes(32).toString("base64"))'`

> **How to check it worked:** Confirm each hex secret is 64 characters long, has no leading or trailing spaces and differs from every other secret

## Route 1: Docker Compose with self-hosted Convex

See [the Docker Compose guide](../projects/site/content/docs/nightly/self-hosting/docker-compose.md) for the full beginner walkthrough with reverse-proxy examples. Summary of steps:

1. Clone NeonFlux, enter `projects/`, check out [the code the bot image was built from](#code-that-fits-the-image) and copy [projects/docker-compose.self-hosted.example.yml](../projects/docker-compose.self-hosted.example.yml) to `projects/docker-compose.yml`
2. For a public VPS with a domain, create `projects/.env` setting `CONVEX_CLOUD_ORIGIN=https://convex.example.com`, `CONVEX_SITE_ORIGIN=https://convex-site.example.com` and `NEXT_PUBLIC_DEPLOYMENT_URL=https://convex.example.com`. Skip this file for local or bot-only hosting without a domain
3. Start self-hosted Convex first:

```sh
docker compose up -d convex-backend convex-dashboard
```

> **How to check it worked:** Run `docker compose ps` and confirm `convex-backend` is `healthy`, then run `curl -f http://127.0.0.1:3210/version`

4. Generate the Convex admin key inside the running container:

```sh
docker compose exec convex-backend ./generate_admin_key.sh
```

5. Copy [projects/backend/.env.example](../projects/backend/.env.example) to `projects/backend/.env.local`, delete or comment out `CONVEX_DEPLOY_KEY`, and set `CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210` (or `https://convex.example.com`) and `CONVEX_SELF_HOSTED_ADMIN_KEY=<admin key>`
6. Push NeonFlux's Convex functions from `projects/` (requires Node.js 26 from [projects/.node-version](../projects/.node-version) and pnpm 12 without Corepack):

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

7. Open the Convex admin UI on `http://127.0.0.1:6791` (over an SSH tunnel on a remote VPS, never exposed unauthenticated), sign in with the admin key and add `NEONFLUX_BOT_API_SECRET` and `NEONFLUX_SERVER_ID` (or `NEONFLUX_SERVER_MODE=multi` with no `NEONFLUX_SERVER_ID`) under **Settings -> Environment Variables** (plus `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL` for the optional dashboard)
8. Copy [projects/bot/.env.example](../projects/bot/.env.example) to `projects/bot/.env`, set `FLUXER_BOT_TOKEN`, `CONVEX_URL` (`http://127.0.0.1:3210` for local or bot-only via `network_mode: "service:convex-backend"`, or `https://convex.example.com` with a reverse proxy) and `NEONFLUX_BOT_API_SECRET`, leave `NEONFLUX_SERVER_ID` and `NEONFLUX_SERVER_MODE` unset, and run `docker compose up -d bot`
9. Optional dashboard: Register `https://dashboard.example.com/auth/fluxer/callback` in Fluxer OAuth, place an HTTPS reverse proxy with WebSockets in front of `:3210` and `:3000` (forwarding `Host` and `X-Forwarded-Proto: https`), copy [projects/web/.env.example](../projects/web/.env.example) to `projects/web/.env` with `CONVEX_URL=https://convex.example.com`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=forwarded` and `NEONFLUX_WEBSITE_URL=https://dashboard.example.com`, restart `bot` and run `docker compose --profile dashboard up -d`

> **How to check it worked:** Run `docker compose logs --tail=30 bot` for `NeonFlux started in ...`, send `!ping` in Fluxer and expect `Pong!`, then run `!health` and `!setup` in a staff channel

## Route 2: Portainer Stacks with self-hosted Convex

See [the Portainer guide](../projects/site/content/docs/nightly/self-hosting/portainer.md) for the complete ready-to-paste Portainer stack YAML and screenshots-free browser steps. Key Portainer rules:

- **No relative `env_file:` paths:** Portainer's Web editor does not support `env_file: - ./bot/.env`. Use `environment:` mapped to `${VAR}` variables entered in Portainer's **Environment variables** UI (or **Load variables from .env**)
- **Named volumes only:** Use `convex-data:/convex/data` and `bot-cache:/var/cache/neonflux` with no host bind mounts
- **Generate the admin key in Portainer:** Open **Containers -> `neonflux-convex-backend-1` -> Console -> Connect** and run `./generate_admin_key.sh`
- **Push functions once from Node 26 + pnpm 12:** Check out [the code the bot image was built from](#code-that-fits-the-image), set `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` in `projects/backend/.env.local` (leave `CONVEX_DEPLOY_KEY` unset) and run `pnpm install --frozen-lockfile && pnpm run deploy:prod` from `projects/`
- **Set NeonFlux backend variables in Convex UI:** Open the Convex admin UI on port `6791` (locally or via SSH tunnel) and enter `NEONFLUX_BOT_API_SECRET` and `NEONFLUX_SERVER_ID` (or `NEONFLUX_SERVER_MODE=multi`) under **Settings -> Environment Variables**, then restart `neonflux-bot-1`
- **Updates:** Check out [the code the new image was built from](#code-that-fits-the-image), run `pnpm install --frozen-lockfile` and `pnpm run deploy:prod` first, then open **Stacks -> `neonflux` -> Editor -> Update the stack** with **Re-pull image and redeploy** enabled

## Route 3: Managed cloud (Convex Cloud, Railway and Cloudflare Workers)

See [the Managed cloud guide](../projects/site/content/docs/nightly/self-hosting/managed-cloud.md) for the full step-by-step walkthrough:

1. **Convex Cloud (`dashboard.convex.dev`):** Create a deployment, copy the `.convex.cloud` Deployment URL (never `.convex.site`), set `NEONFLUX_BOT_API_SECRET` and `NEONFLUX_SERVER_ID` (or `NEONFLUX_SERVER_MODE=multi`, plus dashboard variables if used) in **Settings -> Environment Variables**, put the Deploy Key in `projects/backend/.env.local` as `CONVEX_DEPLOY_KEY` only, check out [the code the bot image was built from](#code-that-fits-the-image), and run `pnpm install --frozen-lockfile && pnpm run deploy:prod` (or `pnpm run deploy:dev` for a development deploy key) from `projects/`
2. **Railway (Bot):** Click **New Project -> Deploy a Docker Image**, enter `ghcr.io/neontechspace/neonflux-bot:nightly`, choose a region close to Convex Cloud (for example US East Virginia), leave public domains disabled and add `FLUXER_BOT_TOKEN`, `CONVEX_URL` (`.convex.cloud`) and `NEONFLUX_BOT_API_SECRET` in **Variables** (never `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE`)
3. **Cloudflare Workers (Optional dashboard):** Register `https://<dashboard-domain>/auth/fluxer/callback` in Fluxer OAuth, build from `projects/` with `pnpm --filter @neonflux/web run build:cloudflare` and deploy with `pnpm --dir web dlx wrangler deploy` (or configure Cloudflare Workers Git integration with root `projects`, build command `pnpm --filter @neonflux/web run build:cloudflare` and deploy command `pnpm --dir web dlx wrangler deploy`), set `CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=cloudflare`, `NEONFLUX_WEBSITE_URL` and optional `TURNSTILE_SITE_KEY` (verification works without it), and add a Cloudflare WAF rate-limiting rule on `/auth/*` and `/api/*`

> **Warning:** Never run `convex env set --from-file` on `projects/backend/.env.local`, because the whole file would become application environment variables. The Convex CLI leaves out its own deploy and admin keys, but nothing else

## Source checkout and local development

All workspace pnpm commands run from `projects/` using Node.js 26 ([projects/.node-version](../projects/.node-version), `>=26.13.0 <27`) and pnpm 12 installed without Corepack:

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
pnpm install --frozen-lockfile
pnpm run doctor
```

- **Backend:** Configure `projects/backend/.env.local` (Convex Cloud `CONVEX_DEPLOY_KEY`, or self-hosted `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` with `CONVEX_DEPLOY_KEY` unset) and run `pnpm run deploy:dev` or `pnpm run deploy:prod`. For a separate Convex Cloud staging deployment, create it with `pnpm --filter @neonflux/backend exec convex deployment create staging --type prod` and run `CONVEX_DEPLOY_KEY=<staging key> pnpm run deploy:prod`
- **Bot:** Configure `projects/bot/.env`, build with `pnpm --filter @neonflux/bot run build` and start with `pnpm run start` (or `pnpm run dev:bot` for watch mode)
- **Dashboard:** Register `http://localhost:3000/auth/fluxer/callback` in Fluxer OAuth, set `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL=http://localhost:3000` in Convex, configure `projects/web/.env`, restart the bot and run `pnpm run dev:web` (or `pnpm --filter @neonflux/web run build && pnpm --filter @neonflux/web run start` behind an HTTPS reverse proxy)
- **Containers with Convex Cloud:** Copy [projects/docker-compose.example.yml](../projects/docker-compose.example.yml) to `projects/docker-compose.yml` and run `docker compose up -d` (or `docker compose --profile dashboard up -d`)
- **Local container builds from repository root:**

```sh
docker build -f projects/bot/Dockerfile -t neonflux-bot projects
docker build -f projects/web/Dockerfile -t neonflux-dashboard projects
```

## Common mistakes and fixes

| Symptom or error | Cause | Fix |
| --- | --- | --- |
| Bot exits with code 1 and prints `Set CONVEX_URL to the Convex deployment URL` | Used `.convex.site`, `http://convex-backend:3210` or a URL with a path | Use `.convex.cloud`, an HTTPS proxy origin (`https://convex.example.com`) or `http://127.0.0.1:3210` with `network_mode: "service:convex-backend"` |
| Bot exits with code 1 and prints `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE` | Scope variable was set in the bot environment | Remove both from the bot environment and set them only in Convex **Settings -> Environment Variables** |
| `pnpm run deploy:prod` ignores self-hosted Convex | `CONVEX_DEPLOY_KEY` is still set in `projects/backend/.env.local` | Remove or comment out `CONVEX_DEPLOY_KEY` when using `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` |
| Portainer fails with `env file ... not found` | Relative `env_file:` path was used in Portainer's Web editor | Replace `env_file:` with `environment:` `${VAR}` entries managed in Portainer's **Environment variables** UI |
| Bot prints `The backend refused the bot's key` | `NEONFLUX_BOT_API_SECRET` differs between Convex and the bot or has outer spaces | Copy the exact same 64-character hex secret to both places and restart the bot |
| Dashboard sign-in fails behind a reverse proxy | Proxy stripped `Host` or `X-Forwarded-Proto: https`, or WebSockets are off on `:3210` | Forward `Host` and `X-Forwarded-Proto: https`, enable WebSockets on `:3210`, set `TRUST_PROXY=forwarded` and verify `/auth/fluxer/callback` |

## Operator reference

### Environment ownership matrix

| Variable | Backend (Convex) | Bot (`bot/.env` or container) | Dashboard (`web/.env`, container or Worker) | Local CLI (`backend/.env.local`) |
| --- | --- | --- | --- | --- |
| `CONVEX_DEPLOY_KEY` | No | No | No | Convex Cloud only |
| `CONVEX_SELF_HOSTED_URL` | No | No | No | Self-hosted Convex only |
| `CONVEX_SELF_HOSTED_ADMIN_KEY` | No | No | No | Self-hosted Convex only |
| `CONVEX_URL` (`.convex.cloud`, HTTPS or loopback) | Built in | Yes | Yes | No |
| `NEONFLUX_BOT_API_SECRET` | Yes | Yes | No | No |
| `NEONFLUX_SERVER_MODE` / `NEONFLUX_SERVER_ID` | Yes | Never with backend | No | No |
| `NEONFLUX_WEBSITE_URL` | Yes | Never | HSTS fallback on public HTTPS | No |
| `FLUXER_CLIENT_ID` | Yes | No | Read from Convex | No |
| `FLUXER_CLIENT_SECRET` | No | No | Yes | No |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | Yes | No | No | No |
| `WEB_SESSION_SECRET` | No | No | Yes | No |
| `FLUXER_BOT_TOKEN` | No | Yes | No | No |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | No | Optional (`/var/cache/neonflux` in containers) | No | No |
| `NEONFLUX_HEALTH_PORT` | No | Optional (a port for `/livez`, `/readyz` and the image's health check) | No | No |
| `TRUST_PROXY` | No | No | `cloudflare` or `forwarded` | No |

### Production guardrails

- **Update order:** Check out [the code the new image was built from](#code-that-fits-the-image), deploy the Convex backend first, then update and restart the bot and dashboard so schema and contract versions stay aligned
- **Convex cost cap:** Set `NEONFLUX_MONTHLY_CALL_BUDGET` in Convex Cloud so the built-in bill guard warns at 65% and pauses optional work at 90% before hard limits stop moderation
- **Cloudflare edge rate limiting:** Add a Cloudflare WAF rate-limiting rule on `/auth/*` and `/api/*` so rate limits apply across Worker isolates. The visual check of verification asks `/api/verification` up to 150 times a minute for each member who plays, so the rule has to leave room for that
- **Single vs multi mode:** Single mode serves `NEONFLUX_SERVER_ID` and keeps data forever. Multi mode serves every server the bot joins and purges departed servers after 30 days
- **Self-hosted Convex backups:** Back up the `convex-data` Docker volume (`/convex/data`) regularly and keep the Convex admin UI on port `6791` private on `127.0.0.1`
- **CI and contributor scaling:** `pnpm run check` scales worker concurrency automatically for host core count, with optional `NEONFLUX_TEST_CONCURRENCY`, `NEONFLUX_LINT_THREADS` and `NEONFLUX_TSC_THREADS` overrides
- **Container images:** Published on GHCR as `ghcr.io/neontechspace/neonflux-bot:nightly` and `ghcr.io/neontechspace/neonflux-dashboard:nightly` (non-root UID 1000 and read-only rootfs with `tmpfs: [/tmp]`, with `:latest` and Stable tags once Stable releases begin)

### Deep-dive documentation

- [Configure the backend](BACKEND.md): Full Convex schema, retention, optional services (YouTube, Twitch, X and Turnstile, without which verification uses its visual check alone) and bill guard details
- [Run and develop the bot](BOT.md): Complete command reference, startup diagnostics and feature limits
- [Run the dashboard](WEB.md): Dashboard architecture, session lifecycle, Cloudflare Workers and reverse-proxy details
- [Technology choices](TECHNOLOGY.md): Version ownership, daily Convex call counts and workspace tooling constraints
