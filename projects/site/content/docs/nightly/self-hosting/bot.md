---
title: Bot
description: Create a Fluxer bot application, invite it with required permissions, configure bot environment variables, start the bot and read startup logs
---

The bot is the always-on process that stays connected to Fluxer, answers chat commands and applies dashboard changes. Set up [the backend](./backend.md) first, because the bot asks Convex for its server scope and website origin at startup

For complete copy-paste deployment guides, see [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) or [Managed cloud](./managed-cloud.md)

## Create the Fluxer application

1. Create a Fluxer application with a bot account and copy its private bot token and application ID
2. Invite the bot to the server it should manage. This link asks for every permission NeonFlux's features use, with `<application ID>` replaced:

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

An owner can untick permissions when adding the bot. At the very least it needs to read messages and send replies in the channels it should serve. Once it runs, `!health permissions` names anything missing for the features that are on

In multi mode the dashboard shows the same link as **Add NeonFlux to a server**

## Configure the environment

For Docker Compose or source checkouts, copy the template from `projects/`:

```sh
cp bot/.env.example bot/.env
```

For Portainer or Railway, enter the same keys in the host's environment variables UI instead

| Variable                      | Value                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`            | The private bot token                                                                                                                                                                               |
| `CONVEX_URL`                  | Convex deployment URL: `https://<deployment>.convex.cloud`, `https://convex.example.com`, or `http://127.0.0.1:3210` over loopback                                                                  |
| `NEONFLUX_BOT_API_SECRET`     | The exact same text set in the Convex deployment                                                                                                                                                    |
| `NEONFLUX_CUSTOM_STATUS`      | Optional presence text of at most 128 characters. It shows at DEFCON 3 in single mode and always in multi mode                                                                                      |
| `NEONFLUX_BACKUP_KEY`         | Optional, see [the backup key](./optional-services.md#backup-key)                                                                                                                                   |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | Optional local directory for warm structural cache snapshots (guilds, channels and roles only, never members, users, messages or voice states). In containers, `/var/cache/neonflux` is pre-created |

- Do not set `NEONFLUX_SERVER_ID`, `NEONFLUX_SERVER_MODE` or `NEONFLUX_WEBSITE_URL` in the bot environment. They belong in the Convex deployment, and the bot refuses to start while its own environment sets `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE`
- Real environment variables take precedence over `bot/.env`
- `CONVEX_URL` must use HTTPS (`https://...`) or loopback HTTP (`http://127.0.0.1:...` or `http://localhost:...`), with no credentials, path, query or fragment. Plain Docker container names such as `http://convex-backend:3210` cause exit code 1. In local Docker setups with no domain, attach `bot` with `network_mode: "service:convex-backend"` and `CONVEX_URL=http://127.0.0.1:3210`

Without a backend, leave both backend variables out and set `NEONFLUX_SERVER_ID` to the one server. Commands that need no stored data still work, such as `!ping`, while features that store data are unavailable

## Build and start

### Option A: Published GHCR container image

Pull `ghcr.io/neontechspace/neonflux-bot:nightly` (non-root UID 1000, read-only rootfs compatible with `tmpfs: [/tmp]`, pre-created `/var/cache/neonflux` directory, no HTTP port). Only `:nightly` and `:sha-<7>` exist today. `:latest` and versioned Stable tags such as `:1000.0.0` publish once Stable releases begin

- Full self-host with self-hosted Convex: Copy `projects/docker-compose.self-hosted.example.yml` to `projects/docker-compose.yml` and follow [Docker Compose](./docker-compose.md) or [Portainer](./portainer.md)
- Container with Convex Cloud: Copy `projects/docker-compose.example.yml` to `projects/docker-compose.yml` and run `docker compose up -d`, or deploy `ghcr.io/neontechspace/neonflux-bot:nightly` on Railway following [Managed cloud](./managed-cloud.md)

### Option B: Source checkout

From `projects/`:

```sh
pnpm run build
pnpm run start
```

`pnpm run build` compiles the bot, the website and the public site. `pnpm run start` runs the last build of the bot, so build again after any change

## Check it works

> **How to check it worked:** Confirm the bot logs print `NeonFlux started in single mode for server <id>...` (or multi mode), then send `!ping` in the server and expect `Pong!`. Run `!health` and `!setup` in a staff channel to verify permissions and connection state

No reply can mean the bot cannot read or send in that channel, or that it serves another server. The startup log warns about the second

## Stop it

Press Ctrl+C, or send SIGTERM (Docker sends SIGTERM automatically). Running work gets five seconds to finish

## What the startup log says

| Log line                                                                                                                               | Meaning                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `NeonFlux started in single mode for server <id>, website origin set, backup key not set`                                              | Startup finished. In multi mode it names how many servers Fluxer lists. It says only whether the origin and key are set |
| `Backend budget: normal`                                                                                                               | The [bill guard](./optional-services.md#bill-guard-budget) answered. It can also read `warning`, `paused` or `not set`  |
| `NeonFlux is not in server <id>. Invite the bot to that server or set NEONFLUX_SERVER_ID in the Convex deployment to the right server` | The bot would connect and answer nothing. Fix it and restart                                                            |

Set `FLUXERLY_DEBUG` for more diagnostics

## Common startup failures

Each of these stops the bot with exit code 1. Messages name variables, never their values

| Message starts with                                                         | What to do                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Set FLUXER_BOT_TOKEN`                                                      | Add the private bot token to `bot/.env` or container variables                                                                                                                                                                    |
| `Set CONVEX_URL and NEONFLUX_BOT_API_SECRET`                                | Both are missing. Add them                                                                                                                                                                                                        |
| `Set CONVEX_URL to the Convex deployment URL`                               | The value is missing, malformed, `.convex.site` or a non-loopback HTTP address such as `http://convex-backend:3210`. Use `.convex.cloud`, an HTTPS reverse-proxy origin, or `http://127.0.0.1:3210` with loopback network sharing |
| `Set NEONFLUX_BOT_API_SECRET`                                               | The secret is missing, under 32 characters or has surrounding spaces                                                                                                                                                              |
| `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE`                | Delete it from the bot environment and set it only in the Convex deployment                                                                                                                                                       |
| `Set NEONFLUX_BACKUP_KEY`                                                   | The key is not the base64 encoding of exactly 32 bytes                                                                                                                                                                            |
| `The backend refused the bot's key`                                         | The secret differs between the bot and Convex. Set the exact same text in both                                                                                                                                                    |
| `The backend is not configured`                                             | The Convex deployment's logs name the variable to fix                                                                                                                                                                             |
| `The backend could not be reached`                                          | Check `CONVEX_URL`, reverse-proxy status and network connectivity                                                                                                                                                                 |
| `The backend refused the startup request` or `The backend's startup answer` | The backend and the bot are different versions. [Update the backend](./keeping-it-running.md#update), then the bot                                                                                                                |

## Next step

Continue with [the dashboard](./dashboard.md), or see [First steps](../features/first-steps.md) to start setting up the server
