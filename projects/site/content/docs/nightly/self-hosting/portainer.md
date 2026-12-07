---
title: Portainer
description: Step-by-step beginner guide to self-hosting NeonFlux and self-hosted Convex through Portainer Stacks using GHCR images and browser controls
---

This guide deploys self-hosted Convex, the Convex admin dashboard, the NeonFlux bot and optionally the NeonFlux web dashboard inside Portainer Stacks using published GHCR images and browser controls

Only `:nightly` (and commit tags such as `:sha-<7>`) are published on GitHub Container Registry today. `:latest` and versioned Stable tags such as `:1000.0.0` begin once Stable releases start

## What each piece does

| Term                                                                    | Plain-language meaning                                                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portainer and Stacks                                                    | A web interface for Docker. A **Stack** is a Docker Compose file pasted into Portainer's Web editor and managed with browser buttons                                  |
| Portainer **Environment variables**                                     | Key-value settings entered below the Stack editor (or imported via **Load variables from .env**). Portainer injects them into `${VAR}` placeholders in the stack YAML |
| Named Docker volumes                                                    | Storage managed by Docker itself (`convex-data` and `bot-cache`) so data persists across container updates without fragile host folder paths                          |
| Self-hosted Convex backend (`ghcr.io/get-convex/convex-backend:latest`) | Database and function runtime listening on ports `3210` (API and WebSocket) and `3211` (HTTP actions), stored in `/convex/data`                                       |
| Convex admin dashboard (`ghcr.io/get-convex/convex-dashboard:latest`)   | Private browser UI on port `6791` used to enter NeonFlux's backend settings under **Settings -> Environment Variables**                                               |
| NeonFlux bot (`ghcr.io/neontechspace/neonflux-bot:nightly`)             | Non-root UID 1000 container with read-only root filesystem, `tmpfs` at `/tmp`, `/var/cache/neonflux` cache folder and no HTTP port                                    |
| NeonFlux dashboard (`ghcr.io/neontechspace/neonflux-dashboard:nightly`) | Optional browser settings UI on port `3000` (`HOST=0.0.0.0`, `PORT=3000`, read-only root filesystem with `tmpfs` at `/tmp`)                                           |
| Convex function deploy                                                  | No NeonFlux backend container image exists. Functions in `projects/backend/convex/` are pushed once with `pnpm run deploy:prod` and again whenever NeonFlux updates   |

## Portainer rules to know before starting

Three rules prevent Portainer-specific deployment failures:

- **Never use relative `env_file:` in Portainer's Web editor:** Portainer's Web editor cannot resolve paths such as `env_file: - ./bot/.env`. This guide maps every variable with `environment:` and `${VAR}` entries managed in Portainer's **Environment variables** panel instead
- **Use named volumes only:** The stack below uses Docker-managed volumes (`convex-data` and `bot-cache`) with no host bind mounts
- **Follow the `CONVEX_URL` address rule:** NeonFlux only accepts `https://...` or loopback `http://127.0.0.1:...` and `http://localhost:...`. Plain container names such as `http://convex-backend:3210` stop the bot with exit code 1. The stack attaches `bot` with `network_mode: "service:convex-backend"` so `CONVEX_URL=http://127.0.0.1:3210` works with zero TLS setup for bot-only hosting, while `CONVEX_URL=https://convex.example.com` works behind an HTTPS reverse proxy when running a public dashboard

## What is needed before starting

- A running Portainer CE or BE instance connected to a Docker environment
- A Fluxer account and a Fluxer server to manage
- Access to a machine (the Docker host itself or a local computer reaching `https://convex.example.com`) with Git, Node.js 26 (`projects/.node-version`) and pnpm 12 to push NeonFlux's backend functions with `pnpm run deploy:prod`
- Optional for the web dashboard: Two DNS records (`convex.example.com` and `dashboard.example.com`) behind Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel with HTTPS and WebSocket support

## Step 1: Create the Fluxer bot application and invite the bot

1. Open Fluxer developer settings, create an application and add a bot account
2. Copy the private **bot token**, the **application ID** and the decimal **server ID** (for single mode)
3. Invite the bot to the server with this link (replace `<application ID>`):

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

> **How to check it worked:** Confirm the bot appears in the Fluxer server's member list (it stays offline until Step 6)

## Step 2: Generate private secrets

Generate independent random secrets on any computer with OpenSSL or Node.js and save them in a password manager

With OpenSSL:

```sh
echo "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)"
echo "NEONFLUX_SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "WEB_SESSION_SECRET=$(openssl rand -hex 32)"
```

Or with Node.js:

```sh
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

`NEONFLUX_SESSION_ENCRYPTION_KEY` and `WEB_SESSION_SECRET` are only needed if enabling the optional dashboard in Step 7

For optional encrypted server backups, also generate a 32-byte base64 key with `openssl rand -base64 32` or `node -e 'console.log("NEONFLUX_BACKUP_KEY=" + crypto.randomBytes(32).toString("base64"))'`

> **How to check it worked:** Confirm every hex secret is 64 characters long, has no leading or trailing spaces and is unique

## Step 3: Create the `neonflux` stack in Portainer

1. In Portainer, open the Docker environment and click **Stacks -> Add stack**
2. Set **Name** to `neonflux`
3. Select **Web editor** and paste this stack definition:

```yaml
services:
    convex-backend:
        image: ghcr.io/get-convex/convex-backend:latest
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
        image: ghcr.io/get-convex/convex-dashboard:latest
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
        image: ghcr.io/neontechspace/neonflux-bot:nightly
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

    # Optional: Uncomment this service in Step 7 when running the dashboard behind HTTPS
    # dashboard:
    #     image: ghcr.io/neontechspace/neonflux-dashboard:nightly
    #     ports:
    #         - "127.0.0.1:3000:3000"
    #     environment:
    #         - CONVEX_URL=${CONVEX_URL}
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

4. Scroll down to **Environment variables** and click **Add an environment variable** (or **Load variables from .env**) to enter these values:

| Variable                     | Value                                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`           | Private bot token from Step 1                                                                                           |
| `CONVEX_URL`                 | `http://127.0.0.1:3210` for bot-only with no domain, or `https://convex.example.com` when behind an HTTPS reverse proxy |
| `NEONFLUX_BOT_API_SECRET`    | The 64-character hex secret from Step 2                                                                                 |
| `NEONFLUX_CUSTOM_STATUS`     | Optional status text (leave blank if unused)                                                                            |
| `NEONFLUX_BACKUP_KEY`        | Optional 32-byte base64 key (leave blank if unused)                                                                     |
| `CONVEX_CLOUD_ORIGIN`        | Optional: Set to `https://convex.example.com` when using a public domain                                                |
| `CONVEX_SITE_ORIGIN`         | Optional: Set to `https://convex-site.example.com` when using a public domain                                           |
| `NEXT_PUBLIC_DEPLOYMENT_URL` | Optional: Set to `https://convex.example.com` when using a public domain                                                |

Never add `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` to Portainer's stack variables. Both belong inside the Convex admin dashboard (Step 5)

5. Click **Deploy the stack**

Before Step 4 and Step 5 finish, `neonflux-bot-1` will restart because NeonFlux's Convex functions and variables have not been uploaded yet. That is expected and clears in Step 6

> **How to check it worked:** Open **Containers** in Portainer and confirm `neonflux-convex-backend-1` shows **healthy** and `neonflux-convex-dashboard-1` shows **running**

## Step 4: Generate the Convex admin key in Portainer and push functions

1. In Portainer, open **Containers** and click **`neonflux-convex-backend-1`** (if another stack name was chosen, open `<stack-name>-convex-backend-1`)
2. Click **Console**
3. Leave the shell on `/bin/sh` (or `/bin/bash`) and click **Connect**
4. Inside the browser console, run:

```sh
./generate_admin_key.sh
```

5. Copy the printed admin key into a password manager
6. On the Docker host (or any computer with Node.js 26 and pnpm 12 that can reach `CONVEX_SELF_HOSTED_URL`), clone NeonFlux and copy the backend CLI template:

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
cp backend/.env.example backend/.env.local
```

7. Edit `projects/backend/.env.local`, delete or comment out `CONVEX_DEPLOY_KEY`, and set:

```dotenv
CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
CONVEX_SELF_HOSTED_ADMIN_KEY=<paste admin key from Portainer console>
```

When deploying from a remote laptop over a public HTTPS proxy, set `CONVEX_SELF_HOSTED_URL=https://convex.example.com`

8. Install workspace packages and deploy the backend functions from `projects/`:

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

> **How to check it worked:** Confirm `pnpm run deploy:prod` finishes with `Deployed Convex functions` and zero errors

## Step 5: Set NeonFlux's variables in the Convex admin dashboard

1. Open `http://127.0.0.1:6791` in a browser. On a remote VPS, keep port `6791` bound to `127.0.0.1` and open it privately through an SSH tunnel:

```sh
ssh -L 6791:127.0.0.1:6791 -L 3210:127.0.0.1:3210 <user>@<server-ip>
```

2. Paste the admin key from Step 4 to sign in
3. Open **Settings -> Environment Variables** and add:

| Variable                          | Value                                                                     | When required                                    |
| --------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| `NEONFLUX_BOT_API_SECRET`         | Exact same 64-character hex secret entered in Portainer in Step 3         | Always                                           |
| `NEONFLUX_SERVER_ID`              | Decimal Fluxer server ID                                                  | Single mode (default). Leave unset in multi mode |
| `NEONFLUX_SERVER_MODE`            | `multi` (leave `NEONFLUX_SERVER_ID` unset)                                | Multi-server public bot only                     |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | The 64-character hex key from Step 2                                      | With the optional dashboard                      |
| `FLUXER_CLIENT_ID`                | Fluxer application ID from Step 1                                         | With the optional dashboard                      |
| `NEONFLUX_WEBSITE_URL`            | Public dashboard origin such as `https://dashboard.example.com` (no path) | With the optional dashboard                      |

> **How to check it worked:** Reload **Settings -> Environment Variables** and confirm every required variable is saved with no accidental outer spaces

## Step 6: Restart the bot container and test in Fluxer

1. In Portainer, open **Containers**, select **`neonflux-bot-1`** and click **Restart**
2. Click **Logs** on `neonflux-bot-1`

> **How to check it worked:** Confirm the logs print `NeonFlux started in single mode for server <id>...` (or multi mode). Then send `!ping` in the Fluxer server and expect `Pong!`, followed by `!health` and `!setup` in a staff channel

## Step 7 (optional): Enable the web dashboard behind an HTTPS reverse proxy

1. In Fluxer application OAuth settings, register `https://dashboard.example.com/auth/fluxer/callback`
2. Put Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel with HTTPS and WebSocket support in front of `127.0.0.1:3210` (`https://convex.example.com`) and `127.0.0.1:3000` (`https://dashboard.example.com`, forwarding `Host` and `X-Forwarded-Proto: https`)
3. Confirm `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL=https://dashboard.example.com` are set in the Convex admin dashboard (Step 5)
4. In Portainer, open **Stacks -> `neonflux` -> Editor**
5. Uncomment the `dashboard:` service block in the stack YAML
6. Under **Environment variables**, update `CONVEX_URL` to `https://convex.example.com` (along with `CONVEX_CLOUD_ORIGIN` and `NEXT_PUBLIC_DEPLOYMENT_URL`) and add:

| Variable               | Value                                                              |
| ---------------------- | ------------------------------------------------------------------ |
| `FLUXER_CLIENT_SECRET` | OAuth client secret from the Fluxer application                    |
| `WEB_SESSION_SECRET`   | The 64-character hex secret from Step 2                            |
| `TRUST_PROXY`          | `forwarded` (or `cloudflare` behind Cloudflare Tunnel)             |
| `NEONFLUX_WEBSITE_URL` | `https://dashboard.example.com`                                    |
| `TURNSTILE_SITE_KEY`   | Optional Cloudflare Turnstile widget key for advanced verification |

7. Click **Update the stack** and restart `neonflux-bot-1` if it did not recreate automatically so it picks up `NEONFLUX_WEBSITE_URL`

> **How to check it worked:** Open `https://dashboard.example.com`, sign in with Fluxer and confirm the server's **Overview** loads without errors

## Updating the stack in Portainer

Always push NeonFlux's Convex backend functions BEFORE pulling newer bot and dashboard container images:

1. Pull the updated NeonFlux repository on the machine with `projects/backend/.env.local` and run `pnpm install --frozen-lockfile` followed by `pnpm run deploy:prod` from `projects/`
2. In Portainer, open **Stacks -> `neonflux` -> Editor**
3. Click **Update the stack**, turn on **Re-pull image and redeploy**, and confirm

## Common mistakes and fixes

| Symptom or error                                                                  | Cause                                                                                             | Fix                                                                                                                                             |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Stack deployment fails with `env file ... not found`                              | Relative `env_file: - ./bot/.env` was pasted into Portainer's Web editor                          | Use the `environment:` section with `${VAR}` placeholders and Portainer's **Environment variables** panel instead                               |
| Bot logs print `Set CONVEX_URL to the Convex deployment URL` and exit with code 1 | `CONVEX_URL` was set to `http://convex-backend:3210` or another plain container hostname          | Keep `network_mode: "service:convex-backend"` with `CONVEX_URL=http://127.0.0.1:3210`, or point `CONVEX_URL` at an HTTPS reverse-proxy origin   |
| Bot logs print `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE`       | Scope variables were added inside Portainer's **Environment variables**                           | Remove them from Portainer and add them only in the Convex admin dashboard (**Settings -> Environment Variables**)                              |
| Container `neonflux-convex-backend-1` is not in the list                          | A different Portainer stack name was entered in Step 3                                            | Open `<stack-name>-convex-backend-1` instead                                                                                                    |
| `pnpm run deploy:prod` fails looking for a Convex Cloud key                       | `CONVEX_DEPLOY_KEY` was left set in `backend/.env.local`                                          | Remove or comment out `CONVEX_DEPLOY_KEY` and set only `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`                              |
| Updating the stack keeps running the old `:nightly` build                         | **Re-pull image and redeploy** was left off                                                       | Open **Stacks -> `neonflux` -> Editor**, click **Update the stack** and toggle **Re-pull image and redeploy** on                                |
| Dashboard sign-in fails behind a reverse proxy                                    | Proxy did not forward `Host` or `X-Forwarded-Proto: https`, or WebSockets are disabled on `:3210` | Enable WebSockets on the Convex proxy host, forward `Host` and `X-Forwarded-Proto: https` on the dashboard host and set `TRUST_PROXY=forwarded` |

## Next steps

- Configure permissions and initial features in [First steps](../features/first-steps.md)
- Review single-server vs public multi-server setup in [Server modes](./server-modes.md)
- Add optional features in [Optional services](./optional-services.md)
- Read log monitoring and backup guidance in [Keeping it running](./keeping-it-running.md)
