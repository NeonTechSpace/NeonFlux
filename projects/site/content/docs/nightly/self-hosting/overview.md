---
title: Overview
description: Overview of self-hosting NeonFlux on Fluxer, covering the Convex backend, bot process, optional dashboard website, prerequisites and setup order
---

NeonFlux is a bot for Fluxer, a chat platform. Running it means running three parts and connecting them with a few shared settings

## What gets run

| Part              | What it does                                                                                                                                                                                                                                                                      | Needed                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Convex backend    | Self-hostable backend (open-source Apache 2.0 SDKs and source-available FSL-1.1-Apache-2.0 backend converting to Apache 2.0 after two years) chosen for best-in-class live-update UX. Stores settings and server data, runs scheduled cleanup and answers the bot and the website | Yes                                       |
| Bot               | Connects to Fluxer, answers commands and carries out actions in servers                                                                                                                                                                                                           | Yes                                       |
| Dashboard website | Lets managers change settings in a browser, and holds the member role picker and the advanced verification page                                                                                                                                                                   | No, chat commands keep working without it |

The public homepage and this documentation site are not needed to run a bot

## How the parts fit together

- The bot talks to Fluxer with its own token and to the backend with a shared secret
- The website talks to the backend and signs people in through Fluxer. It never receives the bot token
- A dashboard save goes to the backend, and the bot then applies it after checking permissions
- The backend owns the server mode and the website address. The bot reads both at startup, so they are not set in the bot's own environment

## What is needed before starting

- Node.js 26 and pnpm 12, installed without Corepack. The exact Node version is in `projects/.node-version`, and the workspace selects its own pnpm version
- A Convex account with a cloud development deployment
- A Fluxer account and a server to manage
- For the dashboard on other devices: A public HTTPS address and a reverse proxy
- For advanced verification only: A Cloudflare Turnstile widget

## Get the code

Every command in these pages runs from `projects/`

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
pnpm install --frozen-lockfile
```

To confirm the checkout is healthy, run `pnpm run check`. It needs no token or network connection

## Set it up in this order

1. [Backend](./backend.md): Create the deployment, generate secrets, set Convex variables and publish the functions
2. [Bot](./bot.md): Create the Fluxer application, configure `bot/.env`, build, start and confirm with `!ping`
3. [Dashboard](./dashboard.md): Connect the browser dashboard locally, on Cloudflare Workers or behind an HTTPS reverse proxy
4. [Optional services](./optional-services.md): Turn on Turnstile, stream alerts, feeds, encrypted backups or a monthly call budget

## For experienced operators

- **Backend owns scope and origin:** Set `NEONFLUX_SERVER_MODE`, `NEONFLUX_SERVER_ID`, `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY` in Convex rather than duplicating them into `bot/.env`
- **Production builds:** Use `pnpm run deploy:prod` for production or staging Convex deployments, `ghcr.io/neontechspace/neonflux-bot` (or `pnpm --filter @neonflux/bot run build`) for the bot, and `pnpm --filter @neonflux/web run build:cloudflare` (with optional `CLOUDFLARE_WORKER_NAME` for staging) or `ghcr.io/neontechspace/neonflux-dashboard` for the dashboard
- **Cost protection:** Set `NEONFLUX_MONTHLY_CALL_BUDGET` in Convex so [the bill guard](./optional-services.md#bill-guard-budget) pauses optional work at 90% before hard provider limits stop moderation
- **Safe update order:** Publish backend updates before restarting the bot and dashboard, as [Keeping it running](./keeping-it-running.md#update) describes

## One server or many

- **Single mode:** The bot serves one named server. This is the default
- **Multi mode:** The bot serves every server it is added to, as a public bot

[Server modes](./server-modes.md) explains how to choose and what differs

Multi-arch container images for the bot and dashboard are published on GitHub Container Registry, alongside Cloudflare Workers and source-checkout hosting, as [Keeping it running](./keeping-it-running.md#container-images-and-hosting-options) explains
