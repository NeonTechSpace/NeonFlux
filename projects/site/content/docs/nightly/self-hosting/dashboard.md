---
title: Dashboard
description: Configure Fluxer OAuth, Convex website variables, Cloudflare Workers, container hosting and optional Turnstile for the NeonFlux web dashboard
---

The dashboard runs next to an existing bot and Convex backend. It needs its own origin and runs at the root of it, such as `https://dashboard.example.com`. Every chat command works without the dashboard

For full copy-paste deployment walkthroughs, see [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) or [Managed cloud](./managed-cloud.md)

## Configure the website

Generate `WEB_SESSION_SECRET` with OpenSSL or Node.js:

```sh
echo "WEB_SESSION_SECRET=$(openssl rand -hex 32)"
```

Or with Node.js:

```sh
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

For Docker Compose or source checkouts, copy the template from `projects/`:

```sh
cp web/.env.example web/.env
```

| Variable               | Value                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONVEX_URL`           | The deployment URL, the same HTTPS or loopback origin the bot uses                                                                                                      |
| `FLUXER_CLIENT_SECRET` | The Fluxer application's client secret, from the same application as the bot                                                                                            |
| `WEB_SESSION_SECRET`   | At least 32 random bytes, used to sign the OAuth handshake and encrypt the refresh cookie                                                                               |
| `TURNSTILE_SITE_KEY`   | The public widget key, needed only for [advanced verification](#turn-on-turnstile)                                                                                      |
| `TRUST_PROXY`          | Required on public deployments behind proxies: Set `cloudflare` on Cloudflare Workers or Cloudflare Tunnel, or `forwarded` behind Caddy, Nginx Proxy Manager or Traefik |
| `NEONFLUX_WEBSITE_URL` | Public HTTPS origin fallback such as `https://dashboard.example.com` so HSTS applies on the very first response before Convex is queried                                |

Keep private values out of `VITE_` variables and out of version control

## Register the OAuth callback

In the Fluxer application's OAuth settings, register the callback for the address the website will use:

| Website | Callback                                             |
| ------- | ---------------------------------------------------- |
| Local   | `http://localhost:3000/auth/fluxer/callback`         |
| Public  | `https://dashboard.example.com/auth/fluxer/callback` |

## Set the website origin in Convex

1. In the Convex deployment (**Settings -> Environment Variables**), set `FLUXER_CLIENT_ID` to the application ID
2. Set `NEONFLUX_SESSION_ENCRYPTION_KEY` to a random 64-character hex key (from [Backend](./backend.md#generate-required-secrets))
3. Set `NEONFLUX_WEBSITE_URL` to `http://localhost:3000` or to the public HTTPS origin, with no path
4. Deploy the backend if functions changed (`pnpm run deploy:prod` or `pnpm run deploy:dev`)
5. Restart the bot, which reads `NEONFLUX_WEBSITE_URL` from the deployment at startup

The bot uses this origin for verification links, the install note and the dashboard link

## Start it locally

```sh
pnpm run dev:web
```

> **How to check it worked:** Open `http://localhost:3000`, click sign in with Fluxer and confirm the server's **Overview** loads. Localhost links only work on the machine running the website

## Deploy on Cloudflare Workers

The dashboard deploys separately from the static homepage and docs (`projects/site`), on its own subdomain such as `https://dashboard.example.com`

1. Build the Cloudflare Workers bundle from `projects/` (set `CLOUDFLARE_WORKER_NAME=neonflux-dashboard-staging` to target a separate staging Worker without touching production):

```sh
pnpm --filter @neonflux/web run build:cloudflare
```

2. Set the Worker secrets and variables: `CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=cloudflare`, `NEONFLUX_WEBSITE_URL` (matching the dashboard HTTPS origin) and optionally `TURNSTILE_SITE_KEY`
3. Deploy the generated output from `projects/` with `pnpm --dir web dlx wrangler deploy`, or configure Cloudflare Workers Git integration with `projects` as the root directory, build command `pnpm --filter @neonflux/web run build:cloudflare` and deploy command `pnpm --dir web dlx wrangler deploy` (the generated config sets `keep_vars: true` so redeploys keep dashboard variables)
4. Keep the static homepage and docs (`projects/site`) deployed separately on Cloudflare Workers Static Assets, with `PUBLIC_DASHBOARD_URL` pointing to the dashboard subdomain

In-memory rate limiting and concurrent token-refresh deduplication run per Worker isolate. Add a Cloudflare WAF rate-limiting rule on `/auth/*` and `/api/*` to share rate limits across isolates within each Cloudflare edge location

> **How to check it worked:** Open `https://dashboard.example.com`, sign in with Fluxer and confirm the server's **Overview** opens with live updates

## Move it to a public address with Docker or Node

1. Register the public callback and set the public origin as `NEONFLUX_WEBSITE_URL` in Convex
2. Restart the bot
3. Choose either the published container image or a local Node build:
    - **GHCR container image:** Use `ghcr.io/neontechspace/neonflux-dashboard@sha256:<digest>` (listens on port `3000`, `HOST=0.0.0.0`, `PORT=3000`, non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`). Verify the [image digest against the backend commit](./keeping-it-running.md#update). Use `projects/docker-compose.self-hosted.example.yml` or `projects/docker-compose.example.yml` with `docker compose --profile dashboard up -d`
    - **Source checkout:** Build and start the Node server from `projects/` (listens on port `3000` unless `PORT` is set):

```sh
pnpm run build
pnpm --filter @neonflux/web run start
```

Put a reverse proxy with HTTPS in front of port `3000`. The proxy must pass on the original `Host` header, because the website compares it with the origin and refuses sign-ins that do not match. Set `TRUST_PROXY=forwarded` (with the proxy forwarding `X-Forwarded-Proto: https`) and `NEONFLUX_WEBSITE_URL` in `web/.env` so HSTS applies from the very first response

The website reads the origin and the application ID once from the deployment, so restart it after changing either. After editing `web/.env` in a Compose installation, recreate the dashboard with `docker compose --profile dashboard up -d --no-deps --force-recreate dashboard`. A restart alone keeps the old container environment

> **How to check it worked:** Open `https://dashboard.example.com`, sign in with Fluxer and confirm the browser redirects back to `/auth/fluxer/callback` and loads the server's **Overview**

## Turn on Turnstile

Cloudflare Turnstile guards the start of advanced verification. Sign-in and the settings pages work without it

1. Create a Turnstile widget in Cloudflare for the website's hostname
2. Put its site key in `TURNSTILE_SITE_KEY` in `web/.env` (or Worker variables), then recreate the Compose dashboard or redeploy the website
3. Set its secret as `TURNSTILE_SECRET_KEY` in the Convex deployment

[Optional services](./optional-services.md#turnstile-for-verification) has the details

## Common mistakes and fixes

| Symptom or error                                           | Cause                                                                                              | Fix                                                                                                                                                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Website authentication is not configured`                 | One or more dashboard or Convex website variables are missing or invalid                           | Read the dashboard's startup log (it names every missing or invalid variable) and verify `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY` in Convex |
| `Sign-in is not set up correctly`                          | `FLUXER_CLIENT_SECRET` does not belong to the application in `FLUXER_CLIENT_ID`                    | Use the same application for both values. Recreate the Compose dashboard after environment edits                                                                                    |
| Fluxer rejects the sign-in redirect                        | Callback URL was not registered or mismatches the dashboard origin                                 | Register exact `https://<dashboard-domain>/auth/fluxer/callback` in Fluxer OAuth settings                                                                                           |
| Sign-in fails behind Caddy, Nginx Proxy Manager or Traefik | Proxy dropped `Host` or `X-Forwarded-Proto: https`                                                 | Forward both headers and set `TRUST_PROXY=forwarded` in the dashboard environment                                                                                                   |
| Dashboard shows a live-sync error on self-hosted Convex    | Reverse proxy blocks WebSocket upgrades to port `3210` or `CONVEX_URL` uses a plain container name | Enable WebSockets on `https://convex.example.com` and set `CONVEX_URL=https://convex.example.com`                                                                                   |
| Bot links still omit the dashboard address                 | Bot was not restarted after adding `NEONFLUX_WEBSITE_URL` in Convex                                | Restart the bot process or container                                                                                                                                                |

## Changing the session secret

`WEB_SESSION_SECRET` encrypts the cookie that renews sign-ins. After changing it, renewals stop and each existing session ends when its Fluxer access token runs out. Members then sign in again
