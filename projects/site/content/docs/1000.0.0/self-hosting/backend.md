---
title: Backend
searchTitle: Set up the Convex backend
description: Connect NeonFlux to Convex Cloud or self-hosted Convex, make the secrets, set every variable, load the functions and find the right address
---

The backend is Convex, the database that holds everything NeonFlux knows, with NeonFlux's own functions loaded into it. Bot and dashboard both need it, so it comes first. Three guides set it up from start to finish: [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) and [Managed cloud](./managed-cloud.md). This page is for a setup put together by hand, and for looking up a setting

All commands run in the folder `projects` of a checkout, with Node.js 26 and pnpm 12

## Set it up

1. Save the access to Convex in `backend/.env.local`, as [the next section](#access-to-convex) shows
2. Run `pnpm install --frozen-lockfile`, then `pnpm run deploy:prod`. It ends with `Deployed Convex functions to` and the address
3. Run the two commands below. The first shows a new secret, which the bot needs too, and the second asks for it
4. Run the last command. It asks for the server ID

```sh
node -p "crypto.randomBytes(32).toString('hex')"
pnpm --dir backend exec convex env set NEONFLUX_BOT_API_SECRET
```

```sh
pnpm --dir backend exec convex env set NEONFLUX_SERVER_ID
```

[The bot](./bot.md) comes next. A bot for many servers gets no server ID, see [Server modes](./server-modes.md)

## Access to Convex

`backend/.env.local` tells the commands which Convex to use. It holds either the one line for Convex Cloud or the two lines for self-hosted Convex, never both

### Convex Cloud

```dotenv
CONVEX_DEPLOY_KEY=
```

The key comes from [dashboard.convex.dev](https://dashboard.convex.dev), under **Settings**, **URL & Deploy Key** of the deployment. It needs the right to deploy, and the right to change environment variables for the `convex env` commands. A key of a **Production** deployment goes with `pnpm run deploy:prod`, one of a **Development** deployment with `pnpm run deploy:dev`, which ends with `Convex functions ready!`

### Self-hosted Convex

```dotenv
CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
CONVEX_SELF_HOSTED_ADMIN_KEY=
```

The admin key is printed by `./generate_admin_key.sh` inside the running Convex container, with Compose as `docker compose exec convex-backend ./generate_admin_key.sh`. From another computer, the URL is the public HTTPS address of Convex, or the same `127.0.0.1` through an SSH tunnel

> **Warning:** The deploy key and the admin key give full control over the data. They belong only in this file, never among the variables of the deployment

## Settings

These live in Convex itself. A value in `backend/.env.local` never reaches the functions. They are set with `pnpm --dir backend exec convex env set NAME`, which asks for the value, or under **Settings**, **Environment Variables** on the Convex page: [dashboard.convex.dev](https://dashboard.convex.dev) in the cloud, [port 6791](./docker-compose.md#the-convex-admin-page) when self-hosted. `pnpm --dir backend exec convex env list --names-only` shows which ones are set

| Variable                                                                                                            | Value                                                                                                             | Needed                               |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `NEONFLUX_BOT_API_SECRET`                                                                                           | A random secret of at least 32 characters, without spaces around it. The bot gets exactly the same                | Always                               |
| `NEONFLUX_SERVER_ID`                                                                                                | The ID of the one server to serve                                                                                 | For one server. Not set for many     |
| `NEONFLUX_SERVER_MODE`                                                                                              | `single` or `multi`. Not set means `single`                                                                       | As `multi` for many servers          |
| `NEONFLUX_WEBSITE_URL`                                                                                              | The address of the dashboard, such as `https://dashboard.example.com`, with nothing after the name                | With the [dashboard](./dashboard.md) |
| `FLUXER_CLIENT_ID`                                                                                                  | The application ID of the bot in Fluxer                                                                           | With the dashboard                   |
| `NEONFLUX_SESSION_ENCRYPTION_KEY`                                                                                   | 64 characters from 0 to 9 and a to f, as the command above prints them. It protects the sign-ins of the dashboard | With the dashboard                   |
| `TURNSTILE_SECRET_KEY`, `TURNSTILE_HOSTNAMES`                                                                       | See [Turnstile](./optional-services.md#turnstile-for-verification)                                                | Optional                             |
| `NEONFLUX_WEBSUB_HUB_URL`                                                                                           | See [YouTube alerts](./optional-services.md#youtube-alerts)                                                       | Optional                             |
| `NEONFLUX_TWITCH_CLIENT_ID`, `NEONFLUX_TWITCH_CLIENT_SECRET`                                                        | See [Twitch alerts](./optional-services.md#twitch-alerts)                                                         | Optional                             |
| `NEONFLUX_WEBSUB_CALLBACK_BASE`                                                                                     | See [Callback address](./optional-services.md#callback-address)                                                   | Optional                             |
| `NEONFLUX_X_BEARER_TOKEN`, `NEONFLUX_X_MONTHLY_POST_READS`, `NEONFLUX_X_POLL_MINUTES`, `NEONFLUX_FEED_SOURCE_LIMIT` | See [X feeds](./optional-services.md#x-feeds)                                                                     | Optional                             |
| `NEONFLUX_MONTHLY_CALL_BUDGET`, `NEONFLUX_BUDGET_WARNING_SHARE`                                                     | See [Bill guard budget](./optional-services.md#bill-guard-budget)                                                 | Optional, sensible on Convex Cloud   |

The bot reads the server and the address of the dashboard when it starts, and the dashboard reads its address and the application ID once. After a change to one of them, both are restarted. Every other setting counts at once

`convex env set --from-file` reads many settings from a file. It skips the access keys of Convex, but a file of its own keeps the two kinds apart

## Load the functions

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

This is repeated after every update of the code, before the bot is updated. `CONVEX_DEPLOY_KEY=KEY pnpm run deploy:prod` loads another cloud deployment once without a change to the file

## The right address

| Address                      | What it is                              | Used by                                                                        |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------ |
| Ends in `.convex.cloud`      | Deployment URL of Convex Cloud          | Bot and dashboard, as `CONVEX_URL`                                             |
| Ends in `.convex.site`       | HTTP Actions URL of Convex Cloud        | Only YouTube and Twitch. The bot refuses it                                    |
| `http://127.0.0.1:3210`      | Self-hosted Convex on the same computer | The commands above, and a bot on the same computer or in the network of Convex |
| `https://convex.example.com` | Self-hosted Convex behind a web server  | The dashboard, a bot elsewhere and commands from another computer              |
| `http://127.0.0.1:3211`      | HTTP actions of self-hosted Convex      | Only YouTube and Twitch, through a public HTTPS address                        |

`CONVEX_URL` has to be an HTTPS address or a `127.0.0.1` or `localhost` address, without a path. A container name such as `http://convex-backend:3210` stops the bot

## When something fails

| What shows                                         | What to do                                                                                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Backend not configured`                           | The logs of Convex name the setting that is missing or wrong, never its value. `pnpm --dir backend exec convex logs --history 20` shows them |
| `pnpm run deploy:prod` goes to the wrong Convex    | `backend/.env.local` holds both kinds of access. A filled in `CONVEX_DEPLOY_KEY` wins over self-hosted Convex                                |
| The bot prints `The backend refused the bot's key` | `NEONFLUX_BOT_API_SECRET` differs between Convex and the bot                                                                                 |
| `Dashboard session encryption is misconfigured`    | `NEONFLUX_SESSION_ENCRYPTION_KEY` is missing or has another form than 64 characters from 0 to 9 and a to f                                   |
| `Set FLUXER_CLIENT_ID` in the logs                 | The application ID is missing. Only the dashboard needs it                                                                                   |

## About Convex

Convex keeps the dashboard live without page refreshes, and it can be self-hosted. Its libraries are open source under Apache 2.0. The backend is public under FSL-1.1-Apache-2.0, which becomes Apache 2.0 after two years
