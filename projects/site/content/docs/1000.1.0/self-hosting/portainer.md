---
title: Portainer
searchTitle: Host a Fluxer bot with Portainer
description: Run NeonFlux and its database as one Portainer stack, load the functions, choose the server and add the web dashboard, all with browser controls
---

This route suits a server that Portainer already manages. The bot and its database, Convex, run as one stack, and logs and settings stay in the browser. Without Portainer, [Docker Compose](./docker-compose.md) needs less typing

## What is needed

- Portainer with a Docker environment
- A computer with [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/en/download) 26 and pnpm 12 (`npm install --global pnpm@12`). It loads NeonFlux into the database, which Portainer cannot do. This can be the Docker server or any other computer with SSH access to it. The blocks below are for the terminal of Linux or macOS, or the Ubuntu terminal of WSL on Windows
- A Fluxer account that has Manage community in the server

## 1. Create the bot in Fluxer

1. In Fluxer, open **User settings**, **Applications** and choose **Create application**
2. Copy the **Bot token** and keep it private. Fluxer shows it only now, and **Regenerate** makes a new one
3. Copy the **Application ID**
4. Right-click the server's icon and choose **Copy community ID**. This is the server ID that step 4 asks for
5. Open the link below with the application ID in place of `APPLICATION_ID`, and choose the server

```text
https://fluxer.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=9008694797888758
```

The bot is now in the server's member list, still offline

## 2. Add the stack

1. Open **Stacks**, **Add stack** and name it `neonflux`
2. Keep **Web editor** and paste the text below
3. Under **Environment variables**, add the three variables that follow it
4. Choose **Deploy the stack**

```yaml
services:
    convex-backend:
        image: ghcr.io/convex/convex-backend:latest
        stop_grace_period: 10s
        stop_signal: SIGINT
        ports:
            - "127.0.0.1:3210:3210"
            - "127.0.0.1:3211:3211"
        volumes:
            - convex-data:/convex/data
        environment:
            - CONVEX_CLOUD_ORIGIN=${CONVEX_CLOUD_ORIGIN:-http://127.0.0.1:3210}
            - CONVEX_SITE_ORIGIN=${CONVEX_SITE_ORIGIN:-http://127.0.0.1:3211}
            - RUST_LOG=${RUST_LOG:-info}
        healthcheck:
            test: ["CMD", "curl", "-f", "http://localhost:3210/version"]
            interval: 5s
            start_period: 10s
        restart: unless-stopped

    convex-dashboard:
        image: ghcr.io/convex/convex-dashboard:latest
        stop_grace_period: 10s
        stop_signal: SIGINT
        ports:
            - "127.0.0.1:6791:6791"
        environment:
            - NEXT_PUBLIC_DEPLOYMENT_URL=${NEXT_PUBLIC_DEPLOYMENT_URL:-http://127.0.0.1:3210}
        depends_on:
            convex-backend:
                condition: service_healthy
        restart: unless-stopped

    bot:
        image: ghcr.io/neontechspace/neonflux-bot:latest
        network_mode: "service:convex-backend"
        environment:
            - FLUXER_BOT_TOKEN=${FLUXER_BOT_TOKEN}
            - CONVEX_URL=${CONVEX_URL}
            - NEONFLUX_BOT_API_SECRET=${NEONFLUX_BOT_API_SECRET}
            - NEONFLUX_CUSTOM_STATUS=${NEONFLUX_CUSTOM_STATUS:-}
            - NEONFLUX_BACKUP_KEY=${NEONFLUX_BACKUP_KEY:-}
            - NEONFLUX_CACHE_SNAPSHOT_DIR=/var/cache/neonflux
        volumes:
            - bot-cache:/var/cache/neonflux
        depends_on:
            convex-backend:
                condition: service_healthy
        read_only: true
        tmpfs:
            - /tmp
        restart: unless-stopped

    # The web dashboard, see the optional step in the guide
    # dashboard:
    #     image: ghcr.io/neontechspace/neonflux-dashboard:latest
    #     ports:
    #         - "127.0.0.1:3000:3000"
    #     environment:
    #         - CONVEX_URL=${NEXT_PUBLIC_DEPLOYMENT_URL}
    #         - FLUXER_CLIENT_SECRET=${FLUXER_CLIENT_SECRET}
    #         - WEB_SESSION_SECRET=${WEB_SESSION_SECRET}
    #         - TRUST_PROXY=${TRUST_PROXY:-forwarded}
    #         - NEONFLUX_WEBSITE_URL=${NEONFLUX_WEBSITE_URL}
    #         - TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY:-}
    #     depends_on:
    #         convex-backend:
    #             condition: service_healthy
    #     read_only: true
    #     tmpfs:
    #         - /tmp
    #     restart: unless-stopped

volumes:
    convex-data:
    bot-cache:
```

| Variable                  | Value                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`        | The bot token from step 1                                                                       |
| `CONVEX_URL`              | `http://127.0.0.1:3210`                                                                         |
| `NEONFLUX_BOT_API_SECRET` | A new random secret that `openssl rand -hex 32` prints in a terminal. Step 4 needs it once more |

In **Containers**, `neonflux-convex-backend-1` turns **healthy**. `neonflux-bot-1` keeps restarting until step 5, because the database is still empty

## 3. Load NeonFlux into the database

1. In **Containers**, open `neonflux-convex-backend-1`, then **Console**, and choose **Connect**
2. Run `./generate_admin_key.sh` there and copy the admin key it prints. This is the password of the database
3. In **Containers**, open `neonflux-bot-1` and copy the value of `org.opencontainers.image.revision` under **Labels**. It names the code the bot was built from
4. Run the blocks below on the computer with Node.js, with that value in place of `REVISION`

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
git checkout REVISION
```

This block asks for the admin key

```sh
printf 'Admin key: ' && read -r key &&
  printf '%s\n' CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 "CONVEX_SELF_HOSTED_ADMIN_KEY=$key" > backend/.env.local
```

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

It ends with `Deployed Convex functions to http://127.0.0.1:3210`

On another computer than the Docker server, a second terminal has to hold this connection open meanwhile, with the real account and address in it. It makes the database reachable under the same address

```sh
ssh -L 3210:127.0.0.1:3210 -L 6791:127.0.0.1:6791 USER@SERVER
```

## 4. Choose the server

```sh
pnpm --dir backend exec convex env set NEONFLUX_BOT_API_SECRET
```

It asks for a value, which is the same secret as in the stack

```sh
pnpm --dir backend exec convex env set NEONFLUX_SERVER_ID
```

It asks for the server ID from step 1. Both answer `Successfully set`. The Convex admin page at `http://127.0.0.1:6791` shows the same settings under **Settings**, **Environment Variables**

A bot for many servers has no server ID, see [Server modes](./server-modes.md)

## 5. Restart the bot

1. In **Containers**, select `neonflux-bot-1` and choose **Restart**
2. Open its **Logs**. After a few seconds they say `NeonFlux started in single mode for server`
3. Send `!ping` in the server. It answers `Pong!`

[First steps](../features/first-steps.md) turns on the first feature

## When a step fails

| What shows                                                   | What to do                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env file` and `not found` when the stack is deployed        | The text of the Compose guide was pasted. The web editor cannot read files such as `./bot/.env`, so the stack above takes every value from **Environment variables** |
| `port is already allocated`                                  | Another program on the server uses port 3210, 3211 or 6791                                                                                                           |
| `neonflux-convex-backend-1` is not in the list               | The stack has another name. The containers start with that name                                                                                                      |
| `pnpm run deploy:prod` cannot reach the database             | From another computer, the SSH connection of step 3 has to stay open                                                                                                 |
| `pnpm run deploy:prod` asks to log in or names Convex Cloud  | `backend/.env.local` holds something else than the two lines of step 3, such as a filled in `CONVEX_DEPLOY_KEY`                                                      |
| `Fluxer rejected the bot token`                              | The token in the stack is incomplete or was replaced. Correct it and choose **Update the stack**                                                                     |
| `Set CONVEX_URL to the Convex deployment URL`                | `CONVEX_URL` names a container, such as `http://convex-backend:3210`. In this stack it is `http://127.0.0.1:3210`                                                    |
| `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE` | These belong into the database only, as in step 4. Remove them from the stack                                                                                        |
| `The backend refused the bot's key`                          | The secret in the stack and the one from step 4 differ. Set the same one in both, without spaces around it                                                           |
| `The backend is not configured`                              | Something of step 4 is missing. The logs on the Convex admin page name it                                                                                            |
| `NeonFlux is not in it yet`                                  | The database runs, but step 3 did not finish. Repeat it, then restart the bot                                                                                        |
| `error from registry: denied` for `ghcr.io/get-convex`       | Convex moved its images. In the stack, change `ghcr.io/get-convex/` to `ghcr.io/convex/` in both places                                                              |
| `Deploy the backend and the bot from the same version`       | The code of step 3 does not fit the bot's image. Repeat step 3 from the label on                                                                                     |
| `NeonFlux is not in server`                                  | The bot was not invited, or the server ID is another one. Correct it and restart the bot                                                                             |

[The bot guide](./bot.md#common-startup-failures) lists every message. The bot reads new values only after **Update the stack**. A restart keeps the old ones

## Optional: The web dashboard

It needs a domain with two names that point at the server, here `convex.example.com` and `dashboard.example.com`, and a web server in front that provides HTTPS, such as Nginx Proxy Manager, Caddy, Traefik or Cloudflare Tunnel

1. In Fluxer, open the application under **Applications**, choose **Add redirect** and enter `https://dashboard.example.com/auth/fluxer/callback`. Save, choose **Regenerate** next to **Client secret** and copy the new one, since Fluxer shows it only then
2. Send `convex.example.com` to `127.0.0.1:3210` and `dashboard.example.com` to `127.0.0.1:3000`. The web server has to allow WebSockets for the first one, and to pass on the `Host` header and `X-Forwarded-Proto: https` for the second. If it runs in a container of its own, it joins the network `neonflux_default` and uses `convex-backend:3210` and `dashboard:3000`
3. Run the block below on the computer with Node.js, with the real name of the dashboard. The last line asks for the application ID
4. In Portainer, open the stack's **Editor**, remove the `#` in front of every line of the `dashboard` service, and add the variables below
5. Choose **Update the stack**, then restart `neonflux-bot-1`

```sh
pnpm --dir backend exec convex env set \
  NEONFLUX_SESSION_ENCRYPTION_KEY "$(openssl rand -hex 32)"
pnpm --dir backend exec convex env set NEONFLUX_WEBSITE_URL https://dashboard.example.com
pnpm --dir backend exec convex env set FLUXER_CLIENT_ID
```

| Variable                     | Value                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `CONVEX_CLOUD_ORIGIN`        | `https://convex.example.com`                                                                       |
| `CONVEX_SITE_ORIGIN`         | `https://convex-site.example.com`, see [Callback address](./optional-services.md#callback-address) |
| `NEXT_PUBLIC_DEPLOYMENT_URL` | `https://convex.example.com`                                                                       |
| `FLUXER_CLIENT_SECRET`       | The client secret from Fluxer                                                                      |
| `WEB_SESSION_SECRET`         | Another new secret from `openssl rand -hex 32`                                                     |
| `NEONFLUX_WEBSITE_URL`       | `https://dashboard.example.com`                                                                    |
| `TRUST_PROXY`                | Only behind Cloudflare Tunnel, as `cloudflare`                                                     |
| `TURNSTILE_SITE_KEY`         | Only with [Turnstile](./optional-services.md#turnstile-for-verification)                           |

`neonflux-dashboard-1` turns **healthy** within a minute once it reaches the database through its public name. Then `https://dashboard.example.com` offers to sign in with Fluxer and opens the server's **Home**. When it does not, [the dashboard guide](./dashboard.md#when-sign-in-does-not-work) has the reasons

`CONVEX_URL` of the bot can stay `http://127.0.0.1:3210`

## Update

1. In **Images**, pull `ghcr.io/neontechspace/neonflux-bot:latest`, and `ghcr.io/neontechspace/neonflux-dashboard:latest` if the dashboard runs. The running containers keep the old image for now
2. Open the new image and copy `org.opencontainers.image.revision` from its labels
3. On the computer with Node.js, run the block below in `NeonFlux/projects`, with that value in place of `REVISION`
4. Open the stack's **Editor** and choose **Update the stack**. The bot starts with the new image. A stack from a nightly build still names `:nightly`, and needs `:latest` in both places first

```sh
git fetch origin
git checkout REVISION
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

[Keeping it running](./keeping-it-running.md#update) explains the order, backups before an update and fixed image versions

## About the stack

- **Settings instead of files:** Relative paths such as `env_file: ./bot/.env` do not work in the web editor. Portainer fills in every `${NAME}` from **Environment variables**
- **Shared network:** `network_mode: "service:convex-backend"` puts the bot into the network of the database, so `127.0.0.1` reaches it. NeonFlux accepts only HTTPS addresses and `127.0.0.1` or `localhost`, never a container name
- **Storage:** All data is in the Docker volume `neonflux_convex-data`. Removing it deletes every setting, case and level
- **Private ports:** 3210, 3211, 6791 and 3000 answer only on the server itself
- **Optional values:** `NEONFLUX_CUSTOM_STATUS` and `NEONFLUX_BACKUP_KEY` can be added to the stack's variables at any time, see [the bot's settings](./bot.md#settings)
