---
title: Keeping it running
description: Update the Convex backend before the bot, monitor key logs, protect secrets and volumes, and manage Docker Compose, Portainer or cloud restarts
---

These steps cover Docker Compose, Portainer Stacks, managed cloud hosting (Convex Cloud, Railway and Cloudflare Workers) and source-checkout deployments

## Update

Update the Convex backend functions before updating the bot or dashboard. When backend and bot versions disagree, the bot can stop at startup and ask for both to be deployed from the same version

1. Pull the latest NeonFlux code on the machine holding `projects/backend/.env.local`
2. From `projects/`, install dependencies and publish the backend functions:

```sh
pnpm install --frozen-lockfile
# Self-hosted Convex, or Convex Cloud production/staging deploy key:
pnpm run deploy:prod
# Convex Cloud development deploy key:
pnpm run deploy:dev
```

3. Update the bot and optional dashboard for the hosting route in use:
    - **Docker Compose:** From `projects/`, pull newer GHCR images and recreate containers with `docker compose pull && docker compose up -d` (add `--profile dashboard` when running the dashboard container)
    - **Portainer:** Open **Stacks -> `neonflux` -> Editor**, click **Update the stack**, turn on **Re-pull image and redeploy**, and confirm
    - **Managed cloud:** Click **Redeploy** on the Railway bot service, and rebuild and redeploy the Cloudflare Worker dashboard if used (`pnpm --filter @neonflux/web run build:cloudflare` followed by `pnpm --dir web dlx wrangler deploy`)
    - **Source checkout:** Stop the bot and dashboard, run `pnpm run build`, then start the bot with `pnpm run start` and the dashboard with `pnpm --filter @neonflux/web run start`

> **How to check it worked:** Confirm the bot logs print `NeonFlux started in ...`, send `!ping` in Fluxer and run `!health` in a staff channel

## Logs worth watching

| Where   | What to look for                                                                                          | What it means                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Bot     | `NeonFlux started in ...`                                                                                 | Startup finished, with the mode and whether the website origin and backup key are set            |
| Bot     | `NeonFlux is not in server <id>`                                                                          | Single mode points at a server the bot is not in                                                 |
| Bot     | `Backend budget: warning` or `paused`, and the bill guard's warnings                                      | The [budget](./optional-services.md#bill-guard-budget) is running out and optional work may stop |
| Bot     | A line every ten minutes with Fluxer requests, backend requests, dropped events and skipped optional jobs | Activity for that interval. An idle interval logs nothing                                        |
| Bot     | A warning with `cause.error`                                                                              | Background work failed. `cause.defect` says whether it was a bug rather than an expected failure |
| Convex  | A variable named in the deployment's logs                                                                 | The backend is not configured. Fix that variable in Convex **Settings -> Environment Variables** |
| Website | A variable named at startup                                                                               | The website is missing that setting, and sign-in is not available                                |

These logs never hold secret values, and bot warnings hold no message text or names. In a server, `!health` and `!recovery` show permission problems and work that needs attention

## Keep keys and secrets

Keep a private offline copy of each of these outside the checkout. Environment files stay out of version control

| Secret                            | Lives in                                  | Worth knowing                                                                                 |
| --------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| `FLUXER_BOT_TOKEN`                | Bot environment                           | Keep it apart from every backend credential                                                   |
| `NEONFLUX_BOT_API_SECRET`         | Convex and bot environment                | Change both together, with no outer spaces                                                    |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | Convex                                    | 64-character hex key. Rotating it invalidates active dashboard sessions immediately           |
| `CONVEX_DEPLOY_KEY`               | `backend/.env.local` (Convex Cloud)       | Never upload it into the deployment's variables                                               |
| `CONVEX_SELF_HOSTED_ADMIN_KEY`    | `backend/.env.local` (self-hosted Convex) | Grants full admin control over self-hosted Convex. Never upload it into application variables |
| `FLUXER_CLIENT_SECRET`            | Dashboard environment                     | Must belong to the application in `FLUXER_CLIENT_ID`                                          |
| `WEB_SESSION_SECRET`              | Dashboard environment                     | Changing it stops sign-in renewal                                                             |
| `NEONFLUX_BACKUP_KEY`             | Bot environment                           | A lost key makes its archives unreadable, so keep an offline copy                             |

Also save the remaining variables configured in Convex, including `TURNSTILE_SECRET_KEY`, `NEONFLUX_WEBSUB_HUB_URL` and Twitch credentials

When self-hosting Convex in Docker or Portainer, back up the `convex-data` Docker volume (`/convex/data`) regularly. Removing that volume deletes stored settings, cases and queues

[Backup archives](../features/backup.md) are made per server by its owner. They are not a full server, database or message backup, and Fluxer attachments are not durable storage for them

## What happens on a restart

- Greeting, schedule and cleanup queues live in the backend, and workers pick them up again
- DEFCON levels come back as they were
- A scheduled post that came due while the bot was down still sends, until local midnight after its due time
- Anything whose outcome is unknown is never resent. It stays visible as uncertain, and `!recovery` lists most such work
- Dashboard changes wait up to two minutes for the bot. After that they fail and nothing changes
- Lists sent with `next` start again from the first page
- A backup owner sends `!backup status` to pick up the newest plan again

Restart the bot after changing the server mode, server ID or website origin in Convex. Restart the dashboard after changing the origin or the application ID

In multi mode, servers start a few at a time. Events wait until their server has started, and a command in a DM may get `This server is still starting. Try again in a moment`

## Container images and hosting options

Multi-arch container images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry:

- **Bot:** `ghcr.io/neontechspace/neonflux-bot:nightly` (non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`, `/var/cache/neonflux` cache folder, no HTTP port)
- **Dashboard (optional):** `ghcr.io/neontechspace/neonflux-dashboard:nightly` (non-root UID 1000, port `3000`, `HOST=0.0.0.0`, `PORT=3000`, read-only rootfs with `tmpfs: [/tmp]`)
- **Backend:** No NeonFlux backend container image exists. Push `projects/backend/convex/` into self-hosted Convex (`ghcr.io/get-convex/convex-backend:latest` and `ghcr.io/get-convex/convex-dashboard:latest`) or Convex Cloud via `pnpm run deploy:prod`

Only `:nightly` and commit tags (`:sha-<7>`) are published today. `:latest` and versioned Stable tags such as `:1000.0.0` begin once Stable releases start

See [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) or [Managed cloud](./managed-cloud.md) for complete hosting setups
