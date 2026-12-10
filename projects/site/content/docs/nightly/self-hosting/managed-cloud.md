---
title: Managed cloud
description: Step-by-step beginner guide to hosting NeonFlux without managing servers, using Convex Cloud, Railway for the bot and Cloudflare Workers for the dashboard
---

This guide hosts NeonFlux without maintaining a Linux VPS, Docker server or TLS reverse proxy: Convex Cloud stores data and runs backend functions, Railway runs the published bot container 24/7 and Cloudflare Workers optionally serves the web dashboard

Only `:nightly` (and commit tags such as `:sha-<7>`) are published on GitHub Container Registry today. `:latest` and versioned Stable tags such as `:1000.0.0` begin once Stable releases start

## What each piece does

| Service                                    | Plain-language meaning                                                                                                                                       | Required                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| Convex Cloud (`dashboard.convex.dev`)      | Managed database and backend function host with HTTPS built in. NeonFlux pushes `projects/backend/convex/` to it from a local terminal                       | Yes                               |
| Railway (`railway.com`)                    | Managed container host that pulls `ghcr.io/neontechspace/neonflux-bot:nightly` directly from GitHub Container Registry and keeps the bot connected to Fluxer | Yes                               |
| Cloudflare Workers (`dash.cloudflare.com`) | Managed edge host that runs the optional NeonFlux dashboard on a custom HTTPS domain                                                                         | No, chat commands work without it |

## What is needed before starting

- A Fluxer account and a Fluxer server to manage
- A [Convex](https://dashboard.convex.dev) account
- A [Railway](https://railway.com) account
- Git, Node.js 26 (exact version in `projects/.node-version`) and pnpm 12 installed without Corepack on a local computer to push NeonFlux's backend functions (and optionally deploy the dashboard)
- Optional for the web dashboard: A [Cloudflare](https://dash.cloudflare.com) account and a domain managed in Cloudflare

## Step 1: Create the Fluxer bot application and invite the bot

1. Open Fluxer developer settings, create an application and add a bot account
2. Copy the private **bot token**, the **application ID** and the decimal **server ID** (needed for single mode)
3. Open this link in a browser with `<application ID>` replaced to invite the bot to the server:

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

> **How to check it worked:** Open the server's member list in Fluxer and confirm the bot appears (it stays offline until Step 4)

## Step 2: Generate private secrets

Run either the `openssl` commands or the `node` commands below to create independent random secrets and save them in a password manager

With OpenSSL (macOS and Linux):

```sh
echo "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)"
echo "NEONFLUX_SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "WEB_SESSION_SECRET=$(openssl rand -hex 32)"
```

Or with Node.js (Windows, macOS and Linux):

```sh
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

`NEONFLUX_SESSION_ENCRYPTION_KEY` and `WEB_SESSION_SECRET` are only needed if deploying the optional dashboard in Step 5

For optional encrypted backups, also generate a 32-byte base64 key with `openssl rand -base64 32` or `node -e 'console.log("NEONFLUX_BACKUP_KEY=" + crypto.randomBytes(32).toString("base64"))'`

> **How to check it worked:** Confirm each hex secret is 64 characters long with no outer spaces and no reused values

## Step 3: Set up Convex Cloud and deploy backend functions

1. Sign in to [dashboard.convex.dev](https://dashboard.convex.dev) and create a new project
2. Pick the deployment to target: Use the **Production** deployment for a live bot (deployed with `pnpm run deploy:prod`) or the **Development** deployment for testing (deployed with `pnpm run deploy:dev`)
3. Open **Settings -> URL & Deploy Key** and copy the **Deployment URL**, which ends in `.convex.cloud`

> **Important:** Copy the `.convex.cloud` Deployment URL, never the `.convex.site` HTTP Actions URL. The bot refuses `.convex.site`

4. In the same Convex Cloud deployment, open **Settings -> Environment Variables** and add:

| Variable                          | Value                                                                                             | When required                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `NEONFLUX_BOT_API_SECRET`         | The 64-character hex secret from Step 2 (no outer spaces)                                         | Always                                           |
| `NEONFLUX_SERVER_ID`              | Decimal Fluxer server ID from Step 1                                                              | Single mode (default). Leave unset in multi mode |
| `NEONFLUX_SERVER_MODE`            | `multi` (leave `NEONFLUX_SERVER_ID` unset)                                                        | Multi-server public bot only                     |
| `NEONFLUX_MONTHLY_CALL_BUDGET`    | Optional monthly function call cap for [the bill guard](./optional-services.md#bill-guard-budget) | Recommended on Convex Cloud                      |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | The 64-character hex key from Step 2                                                              | With the optional dashboard                      |
| `FLUXER_CLIENT_ID`                | Fluxer application ID from Step 1                                                                 | With the optional dashboard                      |
| `NEONFLUX_WEBSITE_URL`            | Dashboard HTTPS origin such as `https://dashboard.example.com` (no path)                          | With the optional dashboard                      |

5. Return to **Settings -> URL & Deploy Key** and generate a **Deploy Key** for that deployment
6. On a local computer, clone NeonFlux, copy the backend CLI template and paste the key into `projects/backend/.env.local` only:

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
cp backend/.env.example backend/.env.local
```

Set `CONVEX_DEPLOY_KEY=<paste deploy key>` in `backend/.env.local` and leave the commented `CONVEX_SELF_HOSTED_*` lines commented out

> **Warning:** Never run `convex env set --from-file` on `backend/.env.local`. That uploads the deploy key into the deployment's application variables

7. Install workspace packages and push NeonFlux's functions from `projects/`:

```sh
pnpm install --frozen-lockfile
# With a Production deploy key:
pnpm run deploy:prod
# Or, with a Development deploy key:
pnpm run deploy:dev
```

> **How to check it worked:** Confirm the deploy command prints `Deployed Convex functions` and the Convex Cloud **Functions** tab lists NeonFlux modules such as `botService`

## Step 4: Deploy the bot container on Railway

1. Sign in to [Railway](https://railway.com) and click **New Project -> Deploy a Docker Image**
2. Enter the published bot image:

```text
ghcr.io/neontechspace/neonflux-bot:nightly
```

3. Open the new service's **Settings -> Networking** and leave public domains disabled. The bot connects outbound only and listens on no HTTP port
4. Open **Settings -> Region** and pick a region close to the Convex Cloud deployment (for example US East Virginia for a Convex Cloud US East deployment) to reduce latency
5. Open the service's **Variables** tab and add:

| Variable                  | Value                                                            |
| ------------------------- | ---------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`        | Private bot token from Step 1                                    |
| `CONVEX_URL`              | The `.convex.cloud` Deployment URL from Step 3                   |
| `NEONFLUX_BOT_API_SECRET` | Exact same 64-character hex secret set in Convex Cloud in Step 3 |
| `NEONFLUX_CUSTOM_STATUS`  | Optional status text of at most 128 characters                   |
| `NEONFLUX_BACKUP_KEY`     | Optional 32-byte base64 key from Step 2                          |

Never add `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` in Railway. Convex Cloud owns both variables, and the bot stops with exit code 1 if either appears in Railway's variables

6. Deploy the service and open **Deployments -> View Logs**

> **How to check it worked:** Confirm Railway logs show `NeonFlux started in single mode for server <id>...` (or multi mode). Then send `!ping` in the Fluxer server and expect `Pong!`, followed by `!health` and `!setup` in a staff channel

## Step 5 (optional): Deploy the web dashboard on Cloudflare Workers

Skip this step when running chat commands only

1. Pick the HTTPS domain the dashboard will use (for example `https://dashboard.example.com`)
2. In Fluxer application OAuth settings, register this redirect callback URL:

```text
https://<dashboard-domain>/auth/fluxer/callback
```

3. Confirm `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL=https://<dashboard-domain>` are set in Convex Cloud **Settings -> Environment Variables** (Step 3), then restart the Railway bot service so it adopts the website origin
4. Choose either manual CLI deployment or Cloudflare Workers Git integration:

### Option A: Deploy from a terminal with Wrangler

From `projects/`, build the Cloudflare Workers bundle and deploy it:

```sh
pnpm --filter @neonflux/web run build:cloudflare
pnpm --dir web dlx wrangler deploy
```

To deploy a separate staging Worker without touching production, set `CLOUDFLARE_WORKER_NAME=neonflux-dashboard-staging` before `build:cloudflare`

### Option B: Deploy with Cloudflare Workers Git integration

1. In the Cloudflare dashboard, open **Workers & Pages -> Create -> Import a repository** and connect the NeonFlux repository (or a fork)
2. Set **Root directory** to `projects`
3. Set **Build command** to `pnpm --filter @neonflux/web run build:cloudflare`
4. Set **Deploy command** to `pnpm --dir web dlx wrangler deploy`

The generated Wrangler configuration sets `keep_vars: true`, `workers_dev: false` and `preview_urls: false` so later redeploys keep variables entered in the Cloudflare dashboard and keep the dashboard off public `workers.dev` and preview URLs

### Configure Worker variables, domain and WAF rate limiting

1. In the Worker's **Settings -> Variables and Secrets**, add:

| Variable               | Type       | Value                                                              |
| ---------------------- | ---------- | ------------------------------------------------------------------ |
| `CONVEX_URL`           | Plain text | The `.convex.cloud` Deployment URL from Step 3                     |
| `FLUXER_CLIENT_SECRET` | Secret     | OAuth client secret from the Fluxer application                    |
| `WEB_SESSION_SECRET`   | Secret     | The 64-character hex secret from Step 2                            |
| `TRUST_PROXY`          | Plain text | `cloudflare`                                                       |
| `NEONFLUX_WEBSITE_URL` | Plain text | `https://<dashboard-domain>` (no path)                             |
| `TURNSTILE_SITE_KEY`   | Plain text | Optional Cloudflare Turnstile widget key for advanced verification |

2. Attach the custom domain (for example `dashboard.example.com`) under the Worker's **Settings -> Domains & Routes**
3. In the Cloudflare zone's **Security -> WAF -> Rate limiting rules**, add a rate-limiting rule covering `/auth/*` and `/api/*`. In-memory rate limits run per Worker isolate, so a WAF rule enforces shared limits across isolates at each edge location

> **How to check it worked:** Open `https://<dashboard-domain>`, click sign in with Fluxer, approve access and confirm the server's **Overview** loads live server settings

## Updating on managed cloud

Always push backend functions first so the bot and dashboard never talk to an older Convex schema:

1. Pull the latest NeonFlux code and run `pnpm install --frozen-lockfile` followed by `pnpm run deploy:prod` (or `pnpm run deploy:dev`) from `projects/`
2. In Railway, click **Redeploy** on the bot service to pull the newest `ghcr.io/neontechspace/neonflux-bot:nightly` image
3. If running the dashboard, rebuild and redeploy the Cloudflare Worker

## Common mistakes and fixes

| Symptom or error                                                                      | Cause                                                                                                    | Fix                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Railway logs print `Set CONVEX_URL to the Convex deployment URL` and exit with code 1 | `.convex.site` URL was pasted instead of `.convex.cloud`, or a trailing path was included                | Copy the exact `.convex.cloud` Deployment URL from Convex **Settings -> URL & Deploy Key**                                                                                                                                                                 |
| Railway logs print `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE`       | Scope variables were entered in Railway **Variables**                                                    | Delete them from Railway and enter them only in Convex Cloud **Settings -> Environment Variables**                                                                                                                                                         |
| `pnpm run deploy:prod` rejects the key                                                | A Development deploy key was pasted into `backend/.env.local` while running `deploy:prod`, or vice versa | Match the key type to the command (`deploy:prod` for Production keys, `deploy:dev` for Development keys)                                                                                                                                                   |
| Railway logs print `The backend refused the bot's key`                                | `NEONFLUX_BOT_API_SECRET` differs between Convex Cloud and Railway, or has spaces around it              | Set the exact same 64-character hex secret in both places with no outer spaces and redeploy Railway                                                                                                                                                        |
| Bot connects on Railway but ignores `!ping`                                           | Bot was not invited to the server, lacks channel permissions, or `NEONFLUX_SERVER_ID` is wrong           | Invite the bot with the Step 1 link, verify `NEONFLUX_SERVER_ID` in Convex Cloud and redeploy Railway                                                                                                                                                      |
| Cloudflare Worker sign-in shows `Website authentication is not configured`            | Missing variable in Worker secrets/variables or missing `NEONFLUX_WEBSITE_URL` in Convex Cloud           | Check all six Worker variables (`CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=cloudflare`, `NEONFLUX_WEBSITE_URL`) and confirm `FLUXER_CLIENT_ID`, `NEONFLUX_SESSION_ENCRYPTION_KEY` and `NEONFLUX_WEBSITE_URL` in Convex Cloud |
| Fluxer OAuth returns a redirect mismatch error                                        | Callback URL was not registered or does not match the dashboard domain                                   | Register exact `https://<dashboard-domain>/auth/fluxer/callback` in Fluxer application OAuth settings                                                                                                                                                      |
| Bot links still omit or point at the wrong dashboard address                          | Railway bot was not restarted after adding `NEONFLUX_WEBSITE_URL` in Convex Cloud                        | Click **Restart** or **Redeploy** on the Railway bot service                                                                                                                                                                                               |

## Next steps

- Set up server permissions and first features in [First steps](../features/first-steps.md)
- Review single mode and multi mode in [Server modes](./server-modes.md)
- Configure Turnstile, stream alerts, feeds, backups and the bill guard in [Optional services](./optional-services.md)
- Check logs, secret rotation and restarts in [Keeping it running](./keeping-it-running.md)
