---
title: Docker Compose
description: Step-by-step beginner guide to self-hosting NeonFlux and self-hosted Convex together using Docker Compose and published GHCR container images
---

This guide runs the entire NeonFlux stack on one Linux VPS, home server or local computer with zero cloud database accounts: Self-hosted Convex for storage, the Convex admin dashboard web UI, the NeonFlux bot container and optionally the NeonFlux web dashboard container

The examples use a moving `:nightly` tag. Before deploying, [verify the backend commit and pin the corresponding image digests](./keeping-it-running.md#update)

## What each piece does

| Term                                                                    | Plain-language meaning                                                                                                                                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker and Docker Compose                                               | Tools that run prepackaged programs (containers) from one configuration file (`docker-compose.yml`) so dependencies never conflict                                                                 |
| GHCR image                                                              | A ready-to-run container download hosted on GitHub Container Registry (`ghcr.io/...`). No manual bot or dashboard compilation is needed                                                            |
| Self-hosted Convex backend (`ghcr.io/get-convex/convex-backend:latest`) | The database and function engine storing NeonFlux settings and queues on ports `3210` (API and WebSocket) and `3211` (HTTP actions), saved in the `convex-data` Docker volume at `/convex/data`    |
| Convex admin dashboard (`ghcr.io/get-convex/convex-dashboard:latest`)   | A private web interface on port `6791` for viewing logs and setting NeonFlux's backend environment variables under **Settings -> Environment Variables**                                           |
| NeonFlux bot (`ghcr.io/neontechspace/neonflux-bot:nightly`)             | The container that connects to Fluxer and runs commands. Runs as non-root UID 1000 with a read-only filesystem, `tmpfs` at `/tmp`, optional cache volume at `/var/cache/neonflux` and no HTTP port |
| NeonFlux dashboard (`ghcr.io/neontechspace/neonflux-dashboard:nightly`) | Optional container on port `3000` (`HOST=0.0.0.0`, `PORT=3000`, read-only filesystem with `tmpfs` at `/tmp`) serving the browser settings UI                                                       |
| Convex function deploy                                                  | No NeonFlux backend Docker image exists. Instead, `pnpm run deploy:prod` uploads `projects/backend/convex/` into the running Convex container once during setup and whenever NeonFlux updates      |

## Choose local bot-only or a public domain

NeonFlux validates `CONVEX_URL` strictly before connecting. It only permits `https://...` or loopback `http://127.0.0.1:...` and `http://localhost:...`. Setting a plain Docker service address such as `http://convex-backend:3210` makes the bot exit immediately with code 1

Pick one of these two address setups before starting:

| Setup                                                                | How `CONVEX_URL` works                                                                                                                                                                                                                                                                                                        | When to choose it                                                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Option A: Local machine or bot-only server with no domain            | The Compose template attaches `bot` with `network_mode: "service:convex-backend"` so `CONVEX_URL=http://127.0.0.1:3210` reaches Convex over loopback HTTP with zero TLS certificates                                                                                                                                          | Running the bot alone on a home server, local computer or VPS without a domain                       |
| Option B: Public VPS with a domain (required for a public dashboard) | A reverse proxy (Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel) terminates HTTPS with WebSocket support in front of `:3210` (`https://convex.example.com`) and `:3000` (`https://dashboard.example.com`, forwarding `Host` and `X-Forwarded-Proto: https`). Set `CONVEX_URL=https://convex.example.com` everywhere | Running the optional web dashboard for server staff or reaching self-hosted Convex over the internet |

## What is needed before starting

- Docker Engine with the Compose plugin installed (confirm with `docker compose version`)
- Git, Node.js 26 (exact version in `projects/.node-version`) and pnpm 12 installed without Corepack on the machine that runs `pnpm run deploy:prod`
- A Fluxer account and a Fluxer server to manage
- For Option B (public domain and optional dashboard): Two DNS records pointing at the server (such as `convex.example.com` and `dashboard.example.com`) and an HTTPS reverse proxy

## Step 1: Create the Fluxer bot application and invite the bot

1. Open Fluxer developer settings, create an application and add a bot account
2. Copy the private **bot token** and the **application ID**
3. Copy the decimal **server ID** of the Fluxer server to manage (needed for single mode, the default)
4. Open this link in a browser with `<application ID>` replaced to invite the bot to the server:

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

> **How to check it worked:** Open the server's member list in Fluxer and confirm the new bot account appears (it stays offline until Step 6)

## Step 2: Generate private secrets

Run either the `openssl` commands or the `node` commands below to create independent random secrets. Store every output in a password manager and never reuse the same value in two variables

With OpenSSL (built into Linux and macOS):

```sh
echo "NEONFLUX_BOT_API_SECRET=$(openssl rand -hex 32)"
echo "NEONFLUX_SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "WEB_SESSION_SECRET=$(openssl rand -hex 32)"
```

Or with Node.js (works on Linux, macOS and Windows):

```sh
node -e 'console.log("NEONFLUX_BOT_API_SECRET=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("NEONFLUX_SESSION_ENCRYPTION_KEY=" + crypto.randomBytes(32).toString("hex"))'
node -e 'console.log("WEB_SESSION_SECRET=" + crypto.randomBytes(32).toString("hex"))'
```

`NEONFLUX_SESSION_ENCRYPTION_KEY` and `WEB_SESSION_SECRET` are only needed if enabling the optional dashboard in Step 7

For optional encrypted server backups, also generate a 32-byte base64 key with `openssl rand -base64 32` or `node -e 'console.log("NEONFLUX_BACKUP_KEY=" + crypto.randomBytes(32).toString("base64"))'`

> **How to check it worked:** Confirm each hex secret is 64 characters long, contains no spaces at either end and differs from every other secret and token

## Step 3: Clone NeonFlux and start self-hosted Convex

1. Clone the repository and copy the full self-hosting Compose template inside `projects/`:

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
cp docker-compose.self-hosted.example.yml docker-compose.yml
```

The copied `docker-compose.yml` defines four services. Replace the NeonFlux image tags with the verified digests before starting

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
        env_file:
            - ./bot/.env
        volumes:
            - bot-cache:/var/cache/neonflux
        depends_on:
            convex-backend:
                condition: service_healthy
        read_only: true
        tmpfs:
            - /tmp
        restart: unless-stopped

    dashboard:
        image: ghcr.io/neontechspace/neonflux-dashboard:nightly
        profiles:
            - dashboard
        env_file:
            - ./web/.env
        ports:
            - "127.0.0.1:3000:3000"
        depends_on:
            convex-backend:
                condition: service_healthy
        read_only: true
        tmpfs:
            - /tmp
        restart: unless-stopped

volumes:
    convex-data:
    bot-cache:
```

2. For Option B (public VPS with a domain), create `projects/.env` next to `docker-compose.yml` so Convex advertises the public HTTPS origins:

```dotenv
CONVEX_CLOUD_ORIGIN=https://convex.example.com
CONVEX_SITE_ORIGIN=https://convex-site.example.com
NEXT_PUBLIC_DEPLOYMENT_URL=https://convex.example.com
```

Skip that `.env` file for Option A (local machine or bot-only without a domain)

3. Start only the Convex containers first so functions and settings are ready before the bot connects:

```sh
test -e bot/.env || cp bot/.env.example bot/.env
docker compose up -d convex-backend convex-dashboard
```

> **How to check it worked:** Run `docker compose ps` and confirm `convex-backend` reports `healthy`, then run `curl -f http://127.0.0.1:3210/version` and expect a version number response

## Step 4: Generate the Convex admin key and push backend functions

1. Generate the self-hosted admin key inside the running Convex container:

```sh
docker compose exec convex-backend ./generate_admin_key.sh
```

Copy the printed admin key into a password manager. It grants full administrative access to the Convex instance

2. Copy the backend CLI template:

```sh
cp backend/.env.example backend/.env.local
```

3. Edit `backend/.env.local` so `CONVEX_DEPLOY_KEY` is removed or commented out, and set only the two self-hosted variables:

```dotenv
CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
CONVEX_SELF_HOSTED_ADMIN_KEY=<paste admin key from above>
```

If pushing functions from a different computer over HTTPS, set `CONVEX_SELF_HOSTED_URL=https://convex.example.com` instead

4. Install workspace packages and deploy NeonFlux's Convex functions from `projects/`:

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

> **How to check it worked:** Confirm `pnpm run deploy:prod` finishes with `Deployed Convex functions` and zero errors

## Step 5: Set NeonFlux's variables in the Convex admin dashboard

1. Open `http://127.0.0.1:6791` in a browser. On a remote VPS, keep port `6791` bound to `127.0.0.1` and open it privately through an SSH tunnel from a local computer:

```sh
ssh -L 6791:127.0.0.1:6791 -L 3210:127.0.0.1:3210 <user>@<server-ip>
```

2. Sign in to the Convex admin dashboard using the admin key from Step 4
3. Open **Settings -> Environment Variables** and add each required variable:

| Variable                          | Value                                                                                       | When required                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `NEONFLUX_BOT_API_SECRET`         | The 64-character hex secret from Step 2 (no outer spaces)                                   | Always                                           |
| `NEONFLUX_SERVER_ID`              | Decimal Fluxer server ID from Step 1                                                        | Single mode (default). Leave unset in multi mode |
| `NEONFLUX_SERVER_MODE`            | `multi` (leave `NEONFLUX_SERVER_ID` unset)                                                  | Multi-server public bot only                     |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | The 64-character hex key from Step 2                                                        | With the optional dashboard                      |
| `FLUXER_CLIENT_ID`                | Fluxer application ID from Step 1                                                           | With the optional dashboard                      |
| `NEONFLUX_WEBSITE_URL`            | Public dashboard origin such as `https://dashboard.example.com` (no trailing slash or path) | With the optional dashboard                      |

> **Warning:** Never expose port `6791` publicly without authentication, and never run `convex env set --from-file` on `backend/.env.local`

> **How to check it worked:** Reload **Settings -> Environment Variables** in the Convex admin dashboard and confirm every required variable appears with no stray spaces

## Step 6: Configure and start the NeonFlux bot container

1. Edit `bot/.env` created in Step 3 and fill in the required values

```dotenv
FLUXER_BOT_TOKEN=<private bot token from Step 1>
# Option A (local or bot-only): http://127.0.0.1:3210
# Option B (public VPS with domain): https://convex.example.com
CONVEX_URL=http://127.0.0.1:3210
NEONFLUX_BOT_API_SECRET=<exact same secret as Step 5>

# Optional settings
# NEONFLUX_CUSTOM_STATUS=Protecting the server
# NEONFLUX_BACKUP_KEY=<optional 32-byte base64 key>
# NEONFLUX_CACHE_SNAPSHOT_DIR=/var/cache/neonflux
```

Leave `NEONFLUX_SERVER_ID` and `NEONFLUX_SERVER_MODE` out of `bot/.env`. Convex owns both settings, and the bot refuses to start if either appears in `bot/.env`

2. Start the bot container from `projects/`

```sh
docker compose up -d bot
```

> **How to check it worked:** Run `docker compose logs --tail=30 bot` and confirm it prints `NeonFlux started in single mode for server <id>...` (or multi mode). Then send `!ping` in the Fluxer server and expect `Pong!`, followed by `!health` and `!setup` in a staff channel

## Step 7 (optional): Enable the web dashboard behind an HTTPS reverse proxy

Skip this step for chat only. The web role picker, browser verification and dashboard settings require a website

1. In Fluxer application OAuth settings, register this redirect callback URL:

```text
https://dashboard.example.com/auth/fluxer/callback
```

2. Configure an HTTPS reverse proxy with WebSocket support in front of Convex (`127.0.0.1:3210`) and the dashboard (`127.0.0.1:3000`). The proxy must forward the original `Host` header and `X-Forwarded-Proto: https`. A minimal Caddy configuration looks like this:

```caddy
convex.example.com {
    reverse_proxy 127.0.0.1:3210
}

dashboard.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up Host {host}
        header_up X-Forwarded-Proto https
    }
}
```

Nginx Proxy Manager (with **Websockets Support** enabled on both proxy hosts), Traefik and Cloudflare Tunnel work the same way

3. Confirm `NEONFLUX_SESSION_ENCRYPTION_KEY`, `FLUXER_CLIENT_ID` and `NEONFLUX_WEBSITE_URL=https://dashboard.example.com` are saved in the Convex admin dashboard (Step 5)
4. Update `CONVEX_URL=https://convex.example.com` in `bot/.env` if using Option B, then recreate just the bot. A restart alone keeps the old container environment. This leaves the Convex data volume in place

```sh
docker compose up -d --no-deps --force-recreate bot
```

For Option B, substitute the actual public backend address and run this check. It compares only the address and prints no values. Exit code 0 means it matches

```sh
docker compose exec -T bot node -e 'process.exit(process.env.CONVEX_URL === "https://convex.example.com" ? 0 : 1)' && echo "Backend address matches"
```

5. On a fresh install, copy the dashboard environment template and fill in `web/.env`. Skip the copy for an existing file

```sh
cp web/.env.example web/.env
```

```dotenv
CONVEX_URL=https://convex.example.com
FLUXER_CLIENT_SECRET=<OAuth client secret from Fluxer application>
WEB_SESSION_SECRET=<64-character hex secret from Step 2>
TRUST_PROXY=forwarded
NEONFLUX_WEBSITE_URL=https://dashboard.example.com
# Optional: Needed only for browser advanced verification
# TURNSTILE_SITE_KEY=<Cloudflare Turnstile site key>
```

6. Start the dashboard alongside Convex and the bot:

```sh
docker compose --profile dashboard up -d
```

> **How to check it worked:** Open `https://dashboard.example.com`, sign in with Fluxer and confirm the server's **Overview** opens with live settings

## Check local services

From `projects/`, run this after setup or a restart. For a dashboard install, change `dashboard=no` to `dashboard=yes`. The check stops at the first missing service and keeps environment values out of the output

```sh
(
  dashboard=no
  check() {
    service=$1
    shift
    docker compose "$@" ps --status running --services | grep -Fxq "$service" ||
      { echo "$service is down. Check its startup logs and configuration"; exit 1; }
  }
  check convex-backend
  curl -fsS --max-time 5 http://127.0.0.1:3210/version >/dev/null ||
    { echo "Convex API unavailable. Check port 3210 and the data volume"; exit 1; }
  check bot
  if [ "$dashboard" = yes ]; then
    check dashboard --profile dashboard
    curl -fsS --max-time 5 http://127.0.0.1:3000/ >/dev/null ||
      { echo "Dashboard unavailable. Check the local port and proxy"; exit 1; }
  fi
  echo "Services running. Check !ping and !health in Fluxer"
)
```

A running container can still have the wrong credentials or server. Continue with [connection, permission and recovery checks](./keeping-it-running.md#check-the-installation)

## Common mistakes and fixes

| Symptom or error                                                                              | Cause                                                                                                     | Fix                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot exits with code 1 and prints `Set CONVEX_URL to the Convex deployment URL`                | `CONVEX_URL` used a plain container hostname such as `http://convex-backend:3210` or included a path      | Use `CONVEX_URL=http://127.0.0.1:3210` with `network_mode: "service:convex-backend"`, or use an HTTPS domain such as `https://convex.example.com`                                                          |
| Bot exits with code 1 and prints `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE` | Server scope variable was placed in `bot/.env`                                                            | Delete `NEONFLUX_SERVER_ID` and `NEONFLUX_SERVER_MODE` from `bot/.env` and set them only in Convex **Settings -> Environment Variables**                                                                   |
| `pnpm run deploy:prod` tries to reach Convex Cloud instead of self-hosted Convex              | `CONVEX_DEPLOY_KEY` is still set in `backend/.env.local`                                                  | Remove or comment out `CONVEX_DEPLOY_KEY` in `backend/.env.local` and keep only `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`                                                                |
| Bot prints `The backend refused the bot's key`                                                | `NEONFLUX_BOT_API_SECRET` differs between `bot/.env` and Convex, or has trailing spaces                   | Copy the exact same 64-character hex string into both places with no outer spaces and run `docker compose up -d --no-deps --force-recreate bot`                                                            |
| Bot logs `NeonFlux is not in server <id>` or ignores `!ping`                                  | Bot was not invited to that server, lacks channel permissions, or `NEONFLUX_SERVER_ID` is wrong           | Invite the bot using the Step 1 link, confirm `NEONFLUX_SERVER_ID` in Convex and restart the bot                                                                                                           |
| Dashboard sign-in fails or rejects the redirect                                               | Reverse proxy did not pass `Host` or `X-Forwarded-Proto: https`, or the OAuth callback URL does not match | Verify proxy headers, set `TRUST_PROXY=forwarded`, confirm `https://<domain>/auth/fluxer/callback` in Fluxer OAuth and run `docker compose --profile dashboard up -d --no-deps --force-recreate dashboard` |
| Dashboard stays stuck on syncing or shows a WebSocket error                                   | Reverse proxy blocks WebSocket upgrades to port `3210`                                                    | Enable WebSocket support on the `convex.example.com` reverse proxy host                                                                                                                                    |
| `docker compose up -d convex-backend` broke bot connectivity                                  | Recreating `convex-backend` replaces the shared network namespace                                         | Run `docker compose up -d` (without naming only one service) so Compose recreates `bot` alongside `convex-backend`                                                                                         |

## Next steps

- Set up server permissions and first features in [First steps](../features/first-steps.md)
- Switch between one server and many in [Server modes](./server-modes.md)
- Turn on Turnstile, stream alerts, feeds or backups in [Optional services](./optional-services.md)
- Follow the backend-first update order and backup checklist in [Keeping it running](./keeping-it-running.md)
