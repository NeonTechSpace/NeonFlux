---
title: Backend
description: Configure Convex Cloud or self-hosted Convex for NeonFlux, generate private secrets, set deployment environment variables and publish backend functions
---

Convex is a self-hostable database and function platform (open-source Apache 2.0 client SDKs and source-available FSL-1.1-Apache-2.0 backend converting to Apache 2.0 after two years) chosen for its live-update UX. It stores server settings, moderation cases, schedules and queues for both the bot and the dashboard, so it comes first

No NeonFlux backend container image exists. NeonFlux deploys the functions in `projects/backend/convex/` into either **Convex Cloud** or **self-hosted Convex** (`ghcr.io/get-convex/convex-backend:latest` plus `ghcr.io/get-convex/convex-dashboard:latest`). For complete end-to-end hosting guides, see [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) or [Managed cloud](./managed-cloud.md)

## Configure CLI credentials

Choose either Option A (Convex Cloud) or Option B (self-hosted Convex). Copy the template from `projects/` first:

```sh
cp backend/.env.example backend/.env.local
```

### Option A: Convex Cloud

1. Open [dashboard.convex.dev](https://dashboard.convex.dev) and select the deployment (Production for a permanent bot, or Development for testing)
2. Open **Settings -> URL & Deploy Key** and copy the **Deployment URL** ending in `.convex.cloud` (never `.convex.site`). Both the bot and the dashboard need it
3. Create a Deploy Key for that deployment and put it in `CONVEX_DEPLOY_KEY` inside `projects/backend/.env.local`
4. Keep the commented `CONVEX_SELF_HOSTED_*` lines commented out

The deploy key belongs only in `projects/backend/.env.local`

### Option B: Self-hosted Convex

1. Run `ghcr.io/get-convex/convex-backend:latest` (ports `3210` API/WebSocket and `3211` HTTP actions, volume `/convex/data`, healthcheck `curl -f http://localhost:3210/version`) and `ghcr.io/get-convex/convex-dashboard:latest` (port `6791`, `NEXT_PUBLIC_DEPLOYMENT_URL`) using [Docker Compose](./docker-compose.md) or [Portainer](./portainer.md)
2. Generate the admin key inside the running Convex container by running `./generate_admin_key.sh`
3. In `projects/backend/.env.local`, remove or comment out `CONVEX_DEPLOY_KEY` so it is unset, and set:

```dotenv
CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
CONVEX_SELF_HOSTED_ADMIN_KEY=<generated admin key>
```

When deploying from another machine through an HTTPS reverse proxy, set `CONVEX_SELF_HOSTED_URL=https://convex.example.com`

## Generate required secrets

Run either the `openssl` commands or the `node` commands once to create independent random secrets:

```sh
echo "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)"
echo "NEONFLUX_SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
```

Or with Node.js:

```sh
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
```

`NEONFLUX_SESSION_ENCRYPTION_KEY` is needed only when running the [dashboard](./dashboard.md)

## Set the deployment's variables

Open **Settings -> Environment Variables** in either the Convex Cloud dashboard or the self-hosted Convex admin dashboard (port `6791`). Values in `.env.local` never reach deployed functions

| Variable                          | Value                                                                                                    | When                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `NEONFLUX_BOT_API_SECRET`         | A random secret of at least 32 characters, without surrounding spaces. The bot needs the exact same text | Always                                     |
| `NEONFLUX_SERVER_ID`              | The decimal ID of the one server to serve                                                                | Single mode. Leave it absent in multi mode |
| `NEONFLUX_SERVER_MODE`            | `single` or `multi`. Unset means `single`                                                                | Multi mode                                 |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | A 64-character hex key used to encrypt stored dashboard sessions and sign browser session tokens         | With the [dashboard](./dashboard.md)       |
| `FLUXER_CLIENT_ID`                | The Fluxer application's ID                                                                              | With the [dashboard](./dashboard.md)       |
| `NEONFLUX_WEBSITE_URL`            | The website origin, such as `https://dashboard.example.com` (no path)                                    | With the [dashboard](./dashboard.md)       |

The [optional services](./optional-services.md) add a few more

Keep `NEONFLUX_BOT_API_SECRET` and `NEONFLUX_SESSION_ENCRYPTION_KEY` separate from each other and from the Fluxer bot token, the OAuth client secret and the Convex deploy or admin key

> **Warning:** Never load `.env.local` with `convex env set --from-file`. That uploads `CONVEX_DEPLOY_KEY` or `CONVEX_SELF_HOSTED_ADMIN_KEY` into the application's environment

## Publish the functions

From `projects/`:

```sh
pnpm install --frozen-lockfile
# Self-hosted Convex, or Convex Cloud production/staging deploy key:
pnpm run deploy:prod
# Convex Cloud development deploy key:
pnpm run deploy:dev
```

Run the matching deploy command again after every backend code update. To target another Convex Cloud deployment without editing `.env.local`, pass `CONVEX_DEPLOY_KEY=<key> pnpm run deploy:prod`

> **How to check it worked:** Confirm the deploy command prints `Deployed Convex functions` with no errors, and confirm `botService` appears under **Functions** in the Convex dashboard

## Use the right URL

| Address                                                 | What it is                                           | Used by                                                                            |
| ------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `.convex.cloud` (Convex Cloud)                          | Deployment URL                                       | The bot and the dashboard, as `CONVEX_URL`                                         |
| `.convex.site` (Convex Cloud)                           | HTTP Actions URL                                     | YouTube and Twitch callbacks only. The bot refuses it                              |
| `https://convex.example.com` (self-hosted with proxy)   | Public HTTPS origin fronting `:3210` with WebSockets | The bot, the dashboard and remote CLI deploys                                      |
| `http://127.0.0.1:3210` (self-hosted local or bot-only) | Loopback HTTP origin                                 | Local CLI deploys, and the bot when using `network_mode: "service:convex-backend"` |

NeonFlux's `CONVEX_URL` check permits only `https://...` or loopback `http://127.0.0.1:...` and `http://localhost:...`. Plain Docker service hostnames such as `http://convex-backend:3210` cause the bot to exit with code 1

## Common mistakes and fixes

| Symptom or error                                         | Cause                                                                                                    | Fix                                                                                                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend answers `503 Backend not configured`             | Missing or invalid scope variable, invalid `NEONFLUX_WEBSITE_URL`, or a short or space-padded bot secret | Check the Convex deployment's logs (they name the variable to fix, never its value) and update it in **Settings -> Environment Variables** |
| `pnpm run deploy:prod` ignores self-hosted Convex        | `CONVEX_DEPLOY_KEY` is still set in `backend/.env.local`                                                 | Remove or comment out `CONVEX_DEPLOY_KEY` when using `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`                           |
| Bot prints `Set CONVEX_URL to the Convex deployment URL` | Used `.convex.site`, `http://convex-backend:3210` or a URL with a path                                   | Use `.convex.cloud`, an HTTPS proxy origin (`https://convex.example.com`), or `http://127.0.0.1:3210` with loopback network sharing        |
| Bot prints `The backend refused the bot's key`           | `NEONFLUX_BOT_API_SECRET` differs between Convex and the bot                                             | Set the same text in Convex and the bot. After editing `bot/.env` with Compose, run `docker compose up -d --no-deps --force-recreate bot`  |

## Next step

Continue with [the bot](./bot.md)
