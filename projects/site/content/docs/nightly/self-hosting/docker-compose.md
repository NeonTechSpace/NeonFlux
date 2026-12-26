---
title: Docker Compose
searchTitle: Host a Fluxer bot with Docker Compose
description: Run NeonFlux and its database on one computer or rented server by pasting a few commands, then add the web dashboard, a public address and backups
---

The bot and its database, Convex, run on one computer as containers, which are finished packages that Docker starts. No account besides Fluxer is needed. The dashboard is optional and can follow later

## What is needed

- A computer that stays on, such as a home server or a small rented server (VPS). The bot is offline while the computer is off
- [Docker](https://docs.docker.com/get-started/get-docker/), [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) 26 on that computer
- A Fluxer account that has Manage community in the server

The commands are for the terminal of Linux or macOS. On Windows, they work in the Ubuntu terminal of WSL. Paste a whole block at a time

```sh
docker compose version
git --version
node --version
openssl version
npm install --global pnpm@12
```

The first four lines each answer with a version, and Node.js has to say `v26.13` or a later `v26`. `command not found` names the program that is still missing. The last line installs pnpm, which fetches the parts NeonFlux is built from. If it ends with `EACCES`, it works with `sudo` in front

## 1. Create the bot in Fluxer

1. In Fluxer, open **User settings**, **Applications** and choose **Create application**
2. Copy the **Bot token** and keep it private. Whoever has it controls the bot. Fluxer shows it only now, and **Regenerate** makes a new one
3. Copy the **Application ID**
4. Right-click the server's icon and choose **Copy community ID**. This is the server ID that step 5 asks for
5. Open the link below with the application ID in place of `APPLICATION_ID`, and choose the server

```text
https://fluxer.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=9008694797888758
```

The bot is now in the server's member list, still offline

## 2. Download NeonFlux

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
docker pull ghcr.io/neontechspace/neonflux-bot:latest
git checkout "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' ghcr.io/neontechspace/neonflux-bot:latest)"
cp docker-compose.self-hosted.example.yml docker-compose.yml
```

Git ends with a line that starts `HEAD is now at`. The long note above it is expected: The fourth command picks exactly the code the downloaded bot was built from, so the bot and its database fit together

All later commands belong in this folder, `NeonFlux/projects`

## 3. Save the bot token

```sh
umask 077
printf 'Bot token: ' && read -r token &&
  printf '%s\n' "FLUXER_BOT_TOKEN=$token" CONVEX_URL=http://127.0.0.1:3210 "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)" > bot/.env
```

It asks for the bot token from step 1. After Enter, the token is in the file `bot/.env`, together with a new random secret that only the bot and the database share. `cut -d= -f1 bot/.env` checks it and shows three names without their values. The first line keeps files made in this terminal private to the own account

## 4. Start the database

```sh
docker compose up -d --wait convex-backend
docker compose exec convex-backend ./generate_admin_key.sh
```

The first command ends with `Healthy`. The second prints the admin key, which is the password of this database. The next block asks for that key

```sh
printf 'Admin key: ' && read -r key &&
  printf '%s\n' CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 "CONVEX_SELF_HOSTED_ADMIN_KEY=$key" > backend/.env.local
```

This block loads NeonFlux into the database, which takes a few minutes the first time

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

It ends with `Deployed Convex functions to http://127.0.0.1:3210`. The note `Packages awaiting approval` from the first command needs nothing

## 5. Choose the server

```sh
pnpm --dir backend exec convex env set \
  NEONFLUX_BOT_API_SECRET "$(grep ^NEONFLUX_BOT_API_SECRET= bot/.env | cut -d= -f2)"
pnpm --dir backend exec convex env set NEONFLUX_SERVER_ID
```

The first command hands the shared secret to the database. The second asks for a value, which is the server ID from step 1. Each answers `Successfully set`

A bot for many servers has no server ID, see [Server modes](./server-modes.md)

## 6. Start the bot

```sh
docker compose up -d bot
docker compose logs --follow bot
```

After a few seconds the log says `NeonFlux started in single mode for server`. Ctrl C leaves the log, and the bot keeps running. Send `!ping` in the server, and it answers `Pong!`

[First steps](../features/first-steps.md) turns on the first feature. After a restart of the computer, bot and database start again together with Docker

## When a step fails

`docker compose logs --tail=30 bot` shows why the bot stopped. The log names settings, never their values. Docker starts a stopped bot again and again, so `docker compose stop bot` comes first when the token is wrong, since Fluxer limits how often an address may ask

| What shows                                                     | What to do                                                                                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permission denied` from a `docker` command                    | On Linux, put `sudo` in front, or add the account to the `docker` group and sign in again                                                                        |
| `no configuration file provided`                               | The terminal is in another folder. `cd NeonFlux/projects` leads back                                                                                             |
| `env file` and `bot/.env not found`                            | Repeat step 3                                                                                                                                                    |
| `port is already allocated` or `address already in use`        | Another program uses port 3210, often a second Convex. Stop it, then repeat step 4                                                                               |
| `pnpm run deploy:prod` asks to log in or names Convex Cloud    | `backend/.env.local` holds something else than the two lines of step 4, such as a filled in `CONVEX_DEPLOY_KEY`. Repeat its second block                         |
| `Fluxer rejected the bot token`                                | The token is incomplete or was replaced. Choose **Regenerate** in Fluxer and repeat step 3, the first command of step 5 and step 6                               |
| `Set CONVEX_URL to the Convex deployment URL`                  | `bot/.env` names another address, such as `http://convex-backend:3210`. With this Compose file it is `http://127.0.0.1:3210`                                     |
| `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE`   | Delete that line from `bot/.env`. The server is chosen in the database only, as in step 5                                                                        |
| `The backend refused the bot's key`                            | The shared secret differs. Repeat the first command of step 5, then run `docker compose restart bot`                                                             |
| `The backend is not configured`                                | Something of step 5 is missing or wrong. `pnpm --dir backend exec convex logs --history 20` names the setting, and Ctrl C ends it                                |
| `The backend could not be reached`                             | `docker compose ps -a` has to show `convex-backend` as `healthy`. Repeat step 4 if not                                                                           |
| `NeonFlux is not in it yet`                                    | The database runs, but the last block of step 4 did not finish. Run it again, then `docker compose restart bot`                                                  |
| `error from registry: denied` for `ghcr.io/get-convex`         | Convex moved its images. In `docker-compose.yml`, change `ghcr.io/get-convex/` to `ghcr.io/convex/` in both places                                               |
| `Deploy the backend and the bot from the same version`         | Repeat the third and fourth command of step 2, then the last block of step 4                                                                                     |
| `NeonFlux is not in server`                                    | The bot was not invited, or the server ID is another one. Repeat the last point of step 1 or the second command of step 5, then run `docker compose restart bot` |
| The log looks right, but `!ping` gets no answer                | NeonFlux may lack a permission in that channel, see [First steps](../features/first-steps.md#when-neonflux-does-not-answer)                                      |
| The bot is offline after `docker compose up -d convex-backend` | The bot shares the network of that container and has to be renewed with it. `docker compose up -d` renews both                                                   |

After a change in `bot/.env`, `docker compose up -d --no-deps --force-recreate bot` starts the bot with the new values. A plain restart keeps the old ones. [The bot guide](./bot.md#common-startup-failures) lists every message

## Optional: The web dashboard

Staff can set up everything in chat. The dashboard adds a website for staff, the role picker, member profiles and the web check of verification

Without a domain, the dashboard still works in a browser on the same computer, see [On the same computer](./dashboard.md#on-the-same-computer). For everyone else it needs a domain with two names that point at the server, here `convex.example.com` and `dashboard.example.com`, and a web server in front that provides HTTPS

1. In Fluxer, open the application under **Applications**, choose **Add redirect** and enter `https://dashboard.example.com/auth/fluxer/callback`. Save, choose **Regenerate** next to **Client secret** and copy the new one, since Fluxer shows it only then
2. Install [Caddy](https://caddyserver.com/docs/install) and give it the configuration below. It fetches the certificates by itself
3. Run the two blocks after it, with the real names in place of `example.com`

```caddy
convex.example.com {
    reverse_proxy 127.0.0.1:3210
}

dashboard.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

```sh
pnpm --dir backend exec convex env set \
  NEONFLUX_SESSION_ENCRYPTION_KEY "$(openssl rand -hex 32)"
pnpm --dir backend exec convex env set NEONFLUX_WEBSITE_URL https://dashboard.example.com
pnpm --dir backend exec convex env set FLUXER_CLIENT_ID
```

The last command asks for the application ID. The next block asks for the client secret

```sh
printf '%s\n' CONVEX_CLOUD_ORIGIN=https://convex.example.com CONVEX_SITE_ORIGIN=https://convex-site.example.com NEXT_PUBLIC_DEPLOYMENT_URL=https://convex.example.com > .env
printf 'Client secret: ' && read -r secret &&
  printf '%s\n' CONVEX_URL=https://convex.example.com "FLUXER_CLIENT_SECRET=$secret" "WEB_SESSION_SECRET=$(openssl rand -hex 32)" TRUST_PROXY=forwarded NEONFLUX_WEBSITE_URL=https://dashboard.example.com > web/.env
```

```sh
docker compose --profile dashboard up -d --wait
docker compose restart bot
```

`projects-dashboard-1` ends as `Healthy` within a minute once it reaches the database through its public name. Then `https://dashboard.example.com` offers to sign in with Fluxer and opens the server's **Home**. When it does not, [the dashboard guide](./dashboard.md#when-sign-in-does-not-work) has the reasons

- **Another web server:** Nginx Proxy Manager, Traefik and Cloudflare Tunnel work too. They have to pass on the `Host` header and `X-Forwarded-Proto: https`, and allow WebSockets for the Convex name. Caddy does all of that by itself. Behind Cloudflare Tunnel, `TRUST_PROXY` is `cloudflare`
- **A web server in a container of its own:** It cannot reach `127.0.0.1` of the computer. Inside this project's Docker network, the addresses are `convex-backend:3210` and `dashboard:3000`
- **The bot's address stays:** `CONVEX_URL` in `bot/.env` can remain `http://127.0.0.1:3210`, which is shorter than the way over the public name. The dashboard needs the public one, because `127.0.0.1` in its container is the container itself
- **YouTube and Twitch alerts:** These need a third public name for port 3211, see [Callback address](./optional-services.md#callback-address)

## The Convex admin page

Convex has a page of its own for logs, stored data and settings:

```sh
docker compose up -d convex-dashboard
```

It opens at `http://127.0.0.1:6791` on the same computer and asks for the admin key. **Settings**, **Environment Variables** holds everything that `convex env set` saves

On a rented server, this command on the own computer brings the page over, with the real account and address in it. It then opens at the same address

```sh
ssh -L 6791:127.0.0.1:6791 -L 3210:127.0.0.1:3210 USER@SERVER
```

> **Warning:** Port 6791 must never be open to the internet. Whoever has the admin key can read and change everything

## Check local services

```sh
docker compose --profile dashboard ps -a
curl -f http://127.0.0.1:3210/version
curl -f http://127.0.0.1:3000/api/readyz
```

`convex-backend` and `bot` have to be `Up`, the first one `(healthy)`. `Restarting` means that a container stops again and again, and its log says why. The second line answers with a version. The third belongs to the dashboard and answers `{"ready":true}` once its settings fit

A running bot can still have a wrong token or server. [Check the installation](./keeping-it-running.md#check-the-installation) goes on from there

## What the Compose file starts

| Service            | Image                                             | Port on `127.0.0.1`                    | Keeps                                           |
| ------------------ | ------------------------------------------------- | -------------------------------------- | ----------------------------------------------- |
| `convex-backend`   | `ghcr.io/convex/convex-backend:latest`            | 3210 for all calls, 3211 for callbacks | All data, in the volume `convex-data`           |
| `convex-dashboard` | `ghcr.io/convex/convex-dashboard:latest`          | 6791                                   | Nothing                                         |
| `bot`              | `ghcr.io/neontechspace/neonflux-bot:latest`       | None                                   | An optional cache in the volume `bot-cache`     |
| `dashboard`        | `ghcr.io/neontechspace/neonflux-dashboard:latest` | 3000                                   | Nothing. Starts only with `--profile dashboard` |

- **Shared network:** `network_mode: "service:convex-backend"` puts the bot into the network of the database, so `127.0.0.1` reaches it. NeonFlux accepts only HTTPS addresses and `127.0.0.1` or `localhost`, never a container name
- **Locked down:** The NeonFlux containers run as user 1000 with a read-only file system and `/tmp` in memory
- **Bot cache:** `NEONFLUX_CACHE_SNAPSHOT_DIR=/var/cache/neonflux` in `bot/.env` keeps the lists of servers, channels and roles over a short restart
- **No NeonFlux backend image:** NeonFlux lives inside Convex as functions, which `pnpm run deploy:prod` loads during setup and after each update
- **Public addresses:** `CONVEX_CLOUD_ORIGIN`, `CONVEX_SITE_ORIGIN` and `NEXT_PUBLIC_DEPLOYMENT_URL` come from the file `.env` next to `docker-compose.yml`. `RUST_LOG` there changes how much Convex logs

With Convex Cloud as the database, [docker-compose.example.yml](https://github.com/NeonTechSpace/NeonFlux/blob/main/projects/docker-compose.example.yml) starts only the bot and the optional dashboard. The database part then follows [Managed cloud](./managed-cloud.md#2-set-up-the-database)

## After the setup

- [Updates, backups and logs](./keeping-it-running.md)
- [YouTube, Twitch and X alerts, backup files and a call budget](./optional-services.md)
- [Every setting of the bot](./bot.md#settings), [the database](./backend.md#settings) and [the dashboard](./dashboard.md#settings)
