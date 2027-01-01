---
title: Server modes
searchTitle: One Fluxer server or many
description: Run NeonFlux in single mode for one Fluxer community or in multi mode as a bot for many servers, switch between the two and see what differs
---

NeonFlux serves either one server or every server it is invited to. One server, called single mode, is the default. Many servers, called multi mode, suits a bot that others may add to their servers too

The choice is a setting of the database, Convex, and the bot reads it when it starts

## Set it up

### One server

```sh
pnpm --dir backend exec convex env set NEONFLUX_SERVER_ID
docker compose restart bot
```

The first command asks for the server ID: In Fluxer, right-click the server's icon and choose **Copy community ID**

### Many servers

```sh
pnpm --dir backend exec convex env remove NEONFLUX_SERVER_ID
pnpm --dir backend exec convex env set NEONFLUX_SERVER_MODE multi
docker compose restart bot
```

The log then says `NeonFlux started in multi mode for` and the number of servers. `convex env remove NEONFLUX_SERVER_MODE` and a server ID lead back to one server

The commands run in `NeonFlux/projects` and fit [Docker Compose](./docker-compose.md). With Portainer or cloud accounts, the same names are changed under **Settings**, **Environment Variables** in Convex, and the bot is restarted there

## What differs

|                           | One server                                            | Many servers                                                                                                 |
| ------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Servers                   | The one in `NEONFLUX_SERVER_ID`                       | Every server the bot is in, without a list or a limit                                                        |
| Adding the bot            | [Invite link](./bot.md#create-the-fluxer-application) | The same link, or **Add NeonFlux to a server** on the dashboard                                              |
| Dashboard opens on        | The server                                            | A choice of servers                                                                                          |
| Status of the bot         | The DEFCON level, and the custom status at DEFCON 3   | Only the custom status                                                                                       |
| Commands in a DM          | Sent as they are                                      | Need `--server` and the server ID after the command name, as in `!backup --server 123456789012345678 status` |
| Bot removed from a server | The data stays                                        | The data stays for 30 days, then it is deleted                                                               |

[Direct messages](../features/first-steps.md#direct-messages) has more on `--server`

## What stays the same

One bot token, one bot and one database serve every server. Each server still has its own settings, waiting work and DEFCON level. Being staff in one server grants nothing in another

In both modes, NeonFlux posts one short note in a server it is new to, with `!help`, `!setup` and the dashboard link

## Good to know

- `NEONFLUX_SERVER_ID` has to be gone in multi mode. Setting it to nothing is not enough
- The bot refuses to start while `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` stands among its own settings, such as in `bot/.env`
- A server that adds the bot back within the 30 days has its data again. Later it starts empty
- All servers share the secret between bot and database. Whoever holds it can reach the data of every server, so server staff never get it, and they cannot change it either
- Multi mode starts servers a few at a time. A DM command may get `This server is still starting. Try again in a moment`
