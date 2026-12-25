---
title: Bot
searchTitle: Create and start the NeonFlux bot
description: Create the Fluxer bot account, invite it with the right permissions, set every bot variable, start it and read what its startup log says
---

The bot is the part that stays connected to Fluxer. [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) and [Managed cloud](./managed-cloud.md) set it up from start to finish. This page is for a setup put together by hand, and for looking up a setting or a message

## Create the Fluxer application

1. In Fluxer, open **User settings**, **Applications** and choose **Create application**. The bot account comes with it
2. Copy the **Bot token** and keep it private. Fluxer shows it only now, and **Regenerate** makes a new one, which ends the old one
3. Copy the **Application ID**
4. Open the link below with the application ID in place of `APPLICATION_ID`, and choose the server. It takes Manage community or Administrator there

```text
https://fluxer.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=9008694797888758
```

The bot is now in the server's member list, still offline. An account whose email address is not set yet, which Fluxer marks with **Claim account**, cannot create applications

The link asks for every permission a feature of NeonFlux uses. Fewer are possible, as long as it can read and answer in the channels it serves. `!health permissions` names what is missing for the features that are on

## Set it up

[The database](./backend.md) has to run first, since the bot asks it which server to serve. In the folder `projects` of a checkout:

1. Copy the settings file with `cp bot/.env.example bot/.env` and fill in `FLUXER_BOT_TOKEN`, `CONVEX_URL` and `NEONFLUX_BOT_API_SECRET`
2. Run the block below
3. Send `!ping` in the server. It answers `Pong!`

```sh
pnpm install --frozen-lockfile
pnpm --filter @neonflux/bot run build
pnpm run start
```

The log ends with `NeonFlux started in single mode for server`. The bot runs as long as this terminal is open. `pnpm run start` starts the last build, so a change of the code needs a new build first

[docker-compose.example.yml](https://github.com/NeonTechSpace/NeonFlux/blob/main/projects/docker-compose.example.yml) runs the finished image with the same `bot/.env` in place of a build, for a database elsewhere. It is copied to `docker-compose.yml` and started with `docker compose up -d`

## Settings

They stand in `bot/.env`, or among the variables of the stack or the container host. A variable of the system or the container wins over the file

| Variable                      | Value                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FLUXER_BOT_TOKEN`            | Always needed. The bot token from Fluxer                                                                                                                                                                           |
| `CONVEX_URL`                  | Always needed. The address of the database: `http://127.0.0.1:3210`, an HTTPS name such as `https://convex.example.com`, or the Deployment URL that ends in `.convex.cloud`. Without a path, a name or a password  |
| `NEONFLUX_BOT_API_SECRET`     | Always needed. Exactly the secret that is set in the database, at least 32 characters without spaces around it                                                                                                     |
| `NEONFLUX_CUSTOM_STATUS`      | A status text of up to 128 characters. For one server it shows at DEFCON 3, for many servers always                                                                                                                |
| `NEONFLUX_BACKUP_KEY`         | Turns on backup files, see [Backup key](./optional-services.md#backup-key)                                                                                                                                         |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | A folder where the bot keeps its lists of servers, channels and roles over a restart, for up to an hour. Members, users, messages and calls are never written. In the image, `/var/cache/neonflux` is ready for it |
| `NEONFLUX_HEALTH_PORT`        | A port for monitoring. `/livez` and `/readyz` then answer with 200 while the bot is well, only on `127.0.0.1`. Without it, no port is open                                                                         |
| `FLUXERLY_DEBUG`              | Adds details to the log                                                                                                                                                                                            |

`NEONFLUX_SERVER_ID` and `NEONFLUX_SERVER_MODE` belong [in the database](./backend.md#settings), and the bot does not start while it finds one of them here. The address of the dashboard comes from the database as well

Without any database, `NEONFLUX_SERVER_ID` stands here and the two backend variables are left out. Then only commands that store nothing work, such as `!ping`

## What the startup log says

| Log line                                     | Meaning                                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NeonFlux started in single mode for server` | The bot runs. The line goes on with the server ID and says whether the address of a dashboard and a backup key are set. In multi mode it counts the servers                           |
| `Backend budget: not set`                    | The database answered. With [a call budget](./optional-services.md#bill-guard-budget) it says `normal`, `warning` or `paused`                                                         |
| `NeonFlux is not in server`                  | The bot runs but answers nobody, because it was not invited to that server or `NEONFLUX_SERVER_ID` in the database names another one. After either is corrected, the bot is restarted |

When both first lines are there and `!ping` still gets no answer, the bot may not read or write in that channel. [First steps](../features/first-steps.md#when-neonflux-does-not-answer) goes through the reasons

## Common startup failures

Each of these ends the bot. The message names a setting, never its value

| Message starts with                                                         | What to do                                                                                                                                                                  |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Set FLUXER_BOT_TOKEN`                                                      | The bot token is missing                                                                                                                                                    |
| `Fluxer rejected the bot token`                                             | The token is incomplete or was replaced, or the account that owns the application is closed or limited                                                                      |
| `Set CONVEX_URL and NEONFLUX_BOT_API_SECRET`                                | Both are missing                                                                                                                                                            |
| `Set CONVEX_URL to the Convex deployment URL`                               | The address is missing or not accepted: It ends in `.convex.site`, has a path, or is plain HTTP to something else than `127.0.0.1` or `localhost`, such as a container name |
| `Set NEONFLUX_BOT_API_SECRET`                                               | The secret is missing, shorter than 32 characters or has a space around it                                                                                                  |
| `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE`                | It is set for the bot, but belongs in the database                                                                                                                          |
| `The backend refused the bot's key`                                         | The secret differs from the one in the database                                                                                                                             |
| `The backend is not configured`                                             | A setting in the database is missing or wrong. The logs of Convex name it                                                                                                   |
| `The backend could not be reached`                                          | The database does not run, or `CONVEX_URL` leads elsewhere                                                                                                                  |
| `The backend refused the startup request` or `The backend's startup answer` | Bot and database have different versions. [Update the database](./keeping-it-running.md#update), then the bot                                                               |
| `Set NEONFLUX_BACKUP_KEY`                                                   | The key is not the base64 form of 32 bytes, or it repeats another secret                                                                                                    |
| `Set NEONFLUX_CUSTOM_STATUS`                                                | The status is longer than 128 characters or holds characters that do not show                                                                                               |
| `Set NEONFLUX_HEALTH_PORT`                                                  | The port is not a number from 0 to 65535                                                                                                                                    |
| `Set NEONFLUX_CACHE_SNAPSHOT_DIR`                                           | The folder's name holds characters that do not show                                                                                                                         |

## Stop it

Ctrl C stops the bot in a terminal, and `docker compose stop bot` stops the container. Work that is running gets five seconds to finish
