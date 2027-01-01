---
title: Keeping it running
searchTitle: Update, back up and repair NeonFlux
description: Update NeonFlux in the right order, back up and restore its database, check the installation, read the logs and keep every key and secret safe
---

Two things need a hand now and then: updates and backups. After a crash or a restart of the computer, Docker starts everything again by itself

## Update

> **From a nightly build:** `docker-compose.yml` still names `neonflux-bot:nightly` and `neonflux-dashboard:nightly`. Both need `latest` in place of `nightly` first, or the old bot keeps running on a newer database

With Docker Compose, this block in `NeonFlux/projects` does everything. It downloads the new bot, picks the code that fits it, updates the database and only then replaces the running bot

```sh
docker pull ghcr.io/neontechspace/neonflux-bot:latest &&
  git fetch origin &&
  git checkout "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' ghcr.io/neontechspace/neonflux-bot:latest)" &&
  pnpm install --frozen-lockfile &&
  pnpm run deploy:prod &&
  docker compose up -d bot
```

`docker compose logs --tail=30 bot` then says `NeonFlux started`, and `!ping` answers in the server. [A backup](#back-up-the-database) right before is the way back when something goes wrong

With the dashboard, two more lines follow:

```sh
docker pull ghcr.io/neontechspace/neonflux-dashboard:latest &&
  docker compose --profile dashboard up -d dashboard
```

[Portainer](./portainer.md#update) and [Managed cloud](./managed-cloud.md#update) have their own steps. A source checkout is updated with `git pull`, `pnpm install --frozen-lockfile`, `pnpm run deploy:prod` and a new build of the bot and the dashboard

- **The database comes first.** Bot and database compare versions when the bot starts. If they differ, it can stop with `Deploy the backend and the bot from the same version`
- **One version for all.** Functions, bot and dashboard come from the same commit. When the last build of the bot and that of the dashboard name different commits, the update waits for the next build
- **A failed step ends the update.** The lines after it are skipped, and the old bot keeps running. Once the cause is gone, the same block starts over
- **Going back** is safe only while the new version has not changed how data is stored. Otherwise the backup from before belongs to the old code
- **Convex itself** is updated separately, with `docker compose pull convex-backend` and `docker compose up -d`, after a backup. If that ends with `denied`, `docker-compose.yml` still names `ghcr.io/get-convex/`, which moved to `ghcr.io/convex/`

## Back up the database

```sh
umask 077
pnpm --dir backend exec convex export \
  --include-file-storage --path "../neonflux-$(date +%F).zip"
```

This saves all data in one file next to `docker-compose.yml`, named after the day, while everything keeps running. The file holds private moderation data, so it belongs in a safe place off this computer. The settings and secrets of the database are not in it, see [Keep keys and secrets](#keep-keys-and-secrets), and neither are the code and jobs that Convex had scheduled. On Convex Cloud, the page of the deployment makes and restores the same backups

With self-hosted Convex, the Docker volume `convex-data` holds all data. Removing it, for example with `docker compose down --volumes`, deletes every setting, case and level. A copy of the volume itself is an exact image of the installation, but only when Convex is stopped meanwhile

[Backup files](../features/backup.md) that a server owner makes in chat are something else: They hold the settings of one server, not the whole installation

## Check the installation

These go from the ground up, after a setup, a change or a restart. The first one that fails shows where to look

1. With Docker Compose, `docker compose ps -a` shows `convex-backend` as `healthy` and `bot` as `Up`. [Check local services](./docker-compose.md#check-local-services) has more
2. The bot's log says `NeonFlux started`. Otherwise it names [the reason](./bot.md#common-startup-failures)
3. `!ping` answers in the server. If not, [First steps](../features/first-steps.md#when-neonflux-does-not-answer) goes through the reasons
4. `!health` says **OK** next to **Connection**. `!health permissions` and `!health safety` name what is missing
5. `!setup` shows the features that should be on as on
6. `!recovery` says `Nothing needs attention`, or names work that failed. A post whose fate is unknown is checked with [`!publish reconcile`](../features/messages.md) before it is sent again
7. With a dashboard, signing in opens **Home**, and a changed setting is still there after a reload

## Read the logs

With Docker Compose, `docker compose logs --tail=100 bot` shows the bot's log and `pnpm --dir backend exec convex logs --history 100` that of the database. The logs hold no secret, no message text and no names

| Where     | What it says                                         | What it means                                                                                                      |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Bot       | `NeonFlux started in`                                | The start is done                                                                                                  |
| Bot       | `NeonFlux is not in server`                          | The database names a server the bot was not invited to                                                             |
| Bot       | `Backend usage reached` or `Optional work is paused` | [The call budget](./optional-services.md#bill-guard-budget) runs out                                               |
| Bot       | `Costs in the last 10 minutes`                       | How much the bot did in that time. Without anything to do, the line is left out                                    |
| Bot       | A warning with `cause.error`                         | Work in the background failed and is tried again or listed in `!recovery`. `cause.defect` tells a bug from a fault |
| Database  | The name of a setting                                | That setting is missing or wrong                                                                                   |
| Dashboard | The name of a setting                                | The same. Until it is corrected, nobody can sign in                                                                |

## Report a bug

**Problem report** on the dashboard's **Home** saves a file that belongs into [a bug report](https://github.com/NeonTechSpace/NeonFlux/issues/new?template=bug_report.yml). It says which versions run, since when, which features are on, which permissions are missing, and what failed how often. It works while the bot is offline too, and then says what it could not find out. No names, messages, IDs or settings are in it, only which browser made it. The file is readable text, so a look before sending is easy

The bot counts from its last start. After a problem, save the file before restarting the bot

## Keep keys and secrets

A copy of `bot/.env`, `backend/.env.local`, `web/.env` and the settings in the database belongs in a password manager. None of these files is part of the repository

| Secret                            | Where it is          | If it changes or gets lost                                                   |
| --------------------------------- | -------------------- | ---------------------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`                | Bot                  | **Regenerate** in Fluxer makes a new one, and the old one ends               |
| `NEONFLUX_BOT_API_SECRET`         | Bot and database     | A new one goes into both, then the bot is restarted                          |
| `NEONFLUX_BACKUP_KEY`             | Bot                  | Backup files made with it cannot be opened any more                          |
| `CONVEX_SELF_HOSTED_ADMIN_KEY`    | `backend/.env.local` | `./generate_admin_key.sh` in the Convex container prints one again           |
| `CONVEX_DEPLOY_KEY`               | `backend/.env.local` | A new one is made on the page of the Convex deployment                       |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | Database             | Everyone on the dashboard is signed out at once                              |
| `WEB_SESSION_SECRET`              | Dashboard            | Everyone signs in again once their current sign-in runs out                  |
| `FLUXER_CLIENT_SECRET`            | Dashboard            | A new one from Fluxer goes into the dashboard, which is then started with it |

`pnpm --dir backend exec convex env list` prints the settings of the database with their values, for that copy. It also holds the keys of Turnstile, Twitch and X

## What happens on a restart

- Greetings, scheduled posts, reminders and cleanups wait in the database, and the bot goes on with them
- A scheduled post that was due while the bot was off still goes out until midnight of its time zone. After that it is skipped
- DEFCON levels stay as they were
- Work whose result is unknown is never repeated by itself. `!recovery` lists most of it
- Lists that were opened with `next` start again from the first page
- The server owner finds out how a restore stands with `!backup status` in a DM

A restart keeps the settings a container was started with. After a change in `bot/.env` or `web/.env`, the container has to be made again:

```sh
docker compose up -d --no-deps --force-recreate bot
docker compose --profile dashboard up -d --no-deps --force-recreate dashboard
```

A plain restart, `docker compose restart bot`, is right after a change of the server, the server mode or the dashboard's address in the database

## Container images

`ghcr.io/neontechspace/neonflux-bot` and `ghcr.io/neontechspace/neonflux-dashboard` exist for `linux/amd64` and `linux/arm64`, with the same tags

| Tag        | What it is                                                                  |
| ---------- | --------------------------------------------------------------------------- |
| `latest`   | The newest stable version. This is the one the guides use                   |
| `1000.0.0` | Exactly this stable version, which is never changed or removed              |
| `1000.0`   | The newest fix of that version                                              |
| `nightly`  | The newest code, built up to once a day. It can break something at any time |

- **Nightly builds go away.** Each new one replaces the one before, also under its own version such as `1000.0.1-nightly.20261228.70`, its `sha-` tag and its digest. Only a stable version is safe to stay on
- **Security updates** of the system inside an image come only with a new version, so an installation that never updates misses them
- **The commit of an image** is in its label `org.opencontainers.image.revision`. The functions in the database come from the same commit
- **A fixed version:** `docker image inspect --format '{{index .RepoDigests 0}}' ghcr.io/neontechspace/neonflux-bot:latest` prints the name with its digest. In `docker-compose.yml` in place of the name with `latest`, it keeps the bot at that version until the line is changed. `1000.0.0` in place of `latest` does the same
- **A checked pair:** Each build of both images on GitHub leaves a file `neonflux-release.json` with their digests and the commit. `node scripts/release-manifest.mjs check` and the path of that file compare it with the checkout and the registry. It needs the code of the release itself, which `git checkout v1000.0.0` picks
- **The Convex images** are named `latest` in the Compose file and can be fixed to a digest the same way

## Restore drill

A backup counts once it was restored. A trial on another computer, or in another folder with other ports, touches nothing that runs:

1. Set up the database there as in [step 4 of Docker Compose](./docker-compose.md#4-start-the-database), from the same commit as the backup
2. Load the backup with the command below and the name of its file. It asks before it replaces anything
3. On the Convex admin page, compare settings, the number of cases and a few members with the real installation
4. Start a bot there only with the token of another application and a server for tests. Two bots with one token both answer, and both send what is due
5. Note how long it took and what is missing since the backup

```sh
pnpm --dir backend exec convex import --replace-all ../neonflux-2030-01-15.zip
```

> **Warning:** The import replaces everything in the database that `backend/.env.local` leads to

- **In an emergency** the same command brings the backup into the real database, while the bot and the dashboard are stopped. The secrets come from their own copy
- **Deletions since the backup** come back with it. When members had their data deleted in the meantime, that has to be done again before the bot starts
- **Work since the backup** is gone, and work that was waiting then is due again, so `!recovery` and the next posts deserve a look
