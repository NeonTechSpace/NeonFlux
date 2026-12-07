---
title: Overview
description: Beginner overview of self-hosting NeonFlux, comparing Docker Compose, Portainer, managed cloud and source checkouts with plain-language definitions
---

NeonFlux is an open-source bot for Fluxer, a chat platform. Self-hosting means running the database backend, the bot process and optionally the browser dashboard on private hardware or managed cloud accounts instead of relying on someone else's host

## What each piece does

No prior background with Docker, Portainer, Convex, Railway or Cloudflare is assumed. Each piece has one clear job:

| Piece                            | What it does                                                                                                                                                                                                                                                                                                  | Required                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Fluxer application and bot token | The bot's account inside Fluxer and the private password that lets the bot sign in and answer commands                                                                                                                                                                                                        | Yes                                                                      |
| Convex backend                   | The database and server-side functions that store server settings, moderation cases, schedules and queues, and push live updates. Runs either self-hosted in Docker or on Convex Cloud (open-source Apache 2.0 SDKs and source-available FSL-1.1-Apache-2.0 backend converting to Apache 2.0 after two years) | Yes                                                                      |
| NeonFlux bot                     | The always-on background process that stays connected to Fluxer, handles chat commands and applies dashboard changes. Published on GitHub Container Registry as `ghcr.io/neontechspace/neonflux-bot:nightly` (non-root UID 1000 container with no HTTP port)                                                  | Yes                                                                      |
| NeonFlux dashboard               | The browser settings interface, member role picker and advanced verification page. Published as `ghcr.io/neontechspace/neonflux-dashboard:nightly` (port `3000`) and also deployable on Cloudflare Workers                                                                                                    | No, every chat command works without it                                  |
| Reverse proxy                    | Software such as Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel that gives private containers public HTTPS addresses with TLS certificates                                                                                                                                                          | Only when running self-hosted Convex or the dashboard on a public domain |
| Public homepage and docs site    | Static marketing and documentation files in `projects/site`                                                                                                                                                                                                                                                   | No, not needed to run a bot                                              |

## Which route to pick

Every route runs the same NeonFlux features and uses the same Fluxer commands. Pick the one that fits the hardware and tools already available:

| Route                                 | Where each piece runs                                                                                                     | Best fit                                                                               | Needs a domain                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [Docker Compose](./docker-compose.md) | Self-hosted Convex, bot and optional dashboard on one Linux VPS, home server or local computer using prebuilt GHCR images | Keeping every byte of data on private hardware with terminal commands                  | No for local or bot-only. Yes for a public dashboard      |
| [Portainer](./portainer.md)           | Same self-hosted Convex and GHCR containers managed inside a browser through Portainer Stacks                             | Managing containers, logs and environment variables in a web UI instead of SSH         | No for bot-only on one host. Yes for a public dashboard   |
| [Managed cloud](./managed-cloud.md)   | Convex Cloud for the backend, Railway for the bot container and optional Cloudflare Workers for the dashboard             | Running NeonFlux without maintaining a Linux server, Docker daemon or TLS certificates | No for bot-only. Optional custom domain for the dashboard |
| Manual or source checkout             | Built and run with Node.js 26 and pnpm 12 using [Backend](./backend.md), [Bot](./bot.md) and [Dashboard](./dashboard.md)  | Contributors, custom builds or mixing hosting providers                                | No for local testing. Yes for a public dashboard          |

## Important rules before starting

Four facts prevent the most common first-time setup errors across every route:

- **Container image tags today:** Only `:nightly` and commit tags (`:sha-<7>`) are published right now. `:latest` and versioned Stable tags such as `:1000.0.0` publish once Stable releases begin
- **No NeonFlux backend container exists:** NeonFlux does not ship a separate backend Docker image. Instead, `pnpm run deploy:prod` (or `pnpm run deploy:dev`) pushes the functions in `projects/backend/convex/` directly into either self-hosted Convex or Convex Cloud
- **The backend owns the server scope and website origin:** `NEONFLUX_SERVER_ID`, `NEONFLUX_SERVER_MODE`, `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY` live only in Convex. The bot reads them at startup and exits with code 1 if `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` is set in the bot's own environment
- **`CONVEX_URL` must use HTTPS or loopback HTTP:** NeonFlux only permits `https://...` or loopback `http://127.0.0.1:...` and `http://localhost:...`. Plain Docker container hostnames such as `http://convex-backend:3210` cause the bot to exit with code 1. Each hosting guide below shows the working address setup

## How the parts fit together

- The bot connects to Fluxer with `FLUXER_BOT_TOKEN` and talks to Convex using a key derived from `NEONFLUX_BOT_API_SECRET`
- The dashboard talks to Convex and signs people in through Fluxer OAuth. The dashboard never receives `FLUXER_BOT_TOKEN`
- A setting saved in the dashboard goes to Convex first, and the bot applies any server-side Fluxer change after rechecking live permissions
- Secrets stay separate: Never reuse the Fluxer bot token, OAuth client secret, Convex deploy or admin key, bot API secret or session encryption key

## One server or many

- **Single mode:** The bot manages one named server set in `NEONFLUX_SERVER_ID` inside Convex. This is the default
- **Multi mode:** The bot serves every server it joins, like a public bot, when `NEONFLUX_SERVER_MODE=multi` is set in Convex and `NEONFLUX_SERVER_ID` is left unset

[Server modes](./server-modes.md) explains the full differences between the two modes

## Set it up in this order

Start with one of the three complete hosting walkthroughs:

1. [Docker Compose](./docker-compose.md): Full self-hosting with GHCR images and self-hosted Convex
2. [Portainer](./portainer.md): Browser-managed full self-hosting with Portainer Stacks
3. [Managed cloud](./managed-cloud.md): Convex Cloud, Railway and optional Cloudflare Workers

Or follow the component guides directly for a source checkout or custom host layout:

1. [Backend](./backend.md): Set up Convex Cloud or self-hosted Convex, generate secrets, set Convex variables and push functions
2. [Bot](./bot.md): Create the Fluxer application, invite the bot, configure bot variables and confirm `!ping`
3. [Dashboard](./dashboard.md): Connect the browser dashboard locally, on Cloudflare Workers or behind an HTTPS reverse proxy
4. [Optional services](./optional-services.md): Enable Turnstile, YouTube and Twitch alerts, X feeds, encrypted backups or a monthly call budget

## For experienced operators

- **Backend owns scope and origin:** Keep `NEONFLUX_SERVER_MODE`, `NEONFLUX_SERVER_ID`, `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY` in Convex rather than duplicating them into bot variables
- **Published images and builds:** Pull `ghcr.io/neontechspace/neonflux-bot:nightly` and `ghcr.io/neontechspace/neonflux-dashboard:nightly` (multi-arch `linux/amd64` and `linux/arm64`, non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`), build Cloudflare Workers with `pnpm --filter @neonflux/web run build:cloudflare` (with optional `CLOUDFLARE_WORKER_NAME` for staging), or push backend updates with `pnpm run deploy:prod`
- **Cost protection on Convex Cloud:** Set `NEONFLUX_MONTHLY_CALL_BUDGET` in Convex so [the bill guard](./optional-services.md#bill-guard-budget) pauses optional work at 90% before hard provider limits stop moderation
- **Safe update order:** Push backend updates before restarting the bot and dashboard, as [Keeping it running](./keeping-it-running.md#update) describes

See [Keeping it running](./keeping-it-running.md#container-images-and-hosting-options) for logs, backup hygiene, restarts and container tag details
