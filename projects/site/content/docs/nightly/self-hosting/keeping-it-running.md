---
title: Keeping it running
description: Update the Convex backend before the bot, monitor key logs, protect secrets and volumes, and manage Docker Compose, Portainer or cloud restarts
---

These steps cover Docker Compose, Portainer Stacks, managed cloud hosting (Convex Cloud, Railway and Cloudflare Workers) and source-checkout deployments

## Update

Update the Convex backend functions before updating the bot or dashboard. When backend and bot versions disagree, the bot can stop at startup and ask for both to be deployed from the same version

1. Record the current backend commit, image digests, configuration and a tested [recovery point](./keeping-it-running.md#restore-drill)
2. Choose one target commit. For containers, check the image build records for the matching bot and optional dashboard digests. Replace each tag with `@sha256:<digest>` where supported. If an image is missing or its revision cannot be verified, stop before changing Convex
3. Check schema changes and rollback compatibility on a disposable installation. Prepare the backend checkout at the target commit. Use the same commit for any source or Worker builds
4. From `projects/`, install dependencies and publish the backend functions. Run just the command for the deployment in use

```sh
pnpm install --frozen-lockfile
# Self-hosted Convex, or Convex Cloud production/staging deploy key:
pnpm run deploy:prod
# Convex Cloud development deploy key:
pnpm run deploy:dev
```

5. Update the bot and optional dashboard for the hosting route in use:
    - **Docker Compose:** From `projects/`, use the verified digests in `docker-compose.yml`, then run `docker compose up -d --no-deps bot` and, when needed, `docker compose --profile dashboard up -d --no-deps dashboard`. Upgrade Convex itself separately
    - **Portainer:** Open **Stacks -> `neonflux` -> Editor**, set the verified image references and click **Update the stack**
    - **Managed cloud:** Verify the selected digest on Railway, redeploy the bot service, and rebuild and redeploy the Cloudflare Worker dashboard if used (`pnpm --filter @neonflux/web run build:cloudflare` followed by `pnpm --dir web dlx wrangler deploy`)
    - **Source checkout:** Stop the bot and dashboard, run `pnpm run build`, then start the bot with `pnpm run start` and the dashboard with `pnpm --filter @neonflux/web run start`

> **How to check it worked:** Confirm the bot logs print `NeonFlux started in ...`, send `!ping` in Fluxer and run `!health` in a staff channel

If a check fails, stop new writes and compare the deployed revisions first. Only revert code against a compatible schema. Otherwise recover a tested snapshot with its matching code in isolation and account for changes since that snapshot before resuming

## Check the installation

Run these checks after setup, changes or a restart. Stop at the first failure

1. Confirm the correct Convex deployment lists the backend functions. For Compose, run the [local service check](./docker-compose.md#check-local-services). For other routes, inspect service status and the [bot startup log](./bot.md#common-startup-failures)
2. Send `!ping` in the intended server. No reply means checking the invite, configured server ID, prefix and channel permissions first
3. As a manager, send `!health` in a staff channel. Expect **Connection** to say **OK**. For storage errors, check the deployment URL and matching bot API secret privately. Review `!health permissions` and `!health safety`, fix missing access or role order and run the checks again
4. Use `!setup` to check the intended features. If a dashboard is installed, sign in at its configured origin, open the correct server and verify a reversible setting in a test server. Save, reload, check it in chat and restore the old value
5. Inspect `!recovery`, then an area such as `!recovery publishing`. Check the destination and reconcile an uncertain post with [`!publish reconcile <post-number>`](../features/messages.md) before considering a retry. Never blindly replay a send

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

## Restore drill

Practice away from production before relying on a backup. Record the snapshot time, restore duration and any gap between the snapshot and the latest writes

1. Save a consistent database snapshot including file storage. For self-hosted Convex, stop writers and Convex before copying the complete `convex-data` volume. Preserve any external storage separately. For cloud hosting, verify which files the provider export includes
2. Restore into an isolated deployment or a new volume under a separate Compose project. Keep production credentials and traffic out, block outbound delivery and leave the bot and dashboard stopped. Never mount the live volume in the drill
3. Check expected settings, record counts and a sample file. Compare the restored deletion records with erasures processed since the snapshot. Reapply missing deletions and reconcile queued work before allowing any traffic
4. Use only a disposable bot and test server for the [installation checks](./keeping-it-running.md#check-the-installation). Record missed steps and time to resume. Keep production offline during a real cutover until the checks pass

The bot-wide archive key stays with the operator. If it is missing, recover the original offline copy before attempting an archive restore. A new key only helps with new archives

## What happens on a restart

- Greeting, schedule and cleanup queues live in the backend, and workers pick them up again
- DEFCON levels come back as they were
- A scheduled post that came due while the bot was down still sends, until local midnight after its due time
- Anything whose outcome is unknown is never resent. It stays visible as uncertain, and `!recovery` lists most such work
- Check the result of a pending dashboard save before trying again. Reload and verify the actual setting in chat
- Lists sent with `next` start again from the first page
- The owner checks the latest [backup plan](../features/backup.md) with `!backup status` in single mode or `!backup --server <server ID> status` in multi mode

After editing a Compose environment file, recreate only the affected container with `docker compose up -d --no-deps --force-recreate bot` or `docker compose --profile dashboard up -d --no-deps --force-recreate dashboard`

Restart the bot after changing the server mode, server ID or website origin in Convex. Restart the dashboard after changing the origin or the application ID

In multi mode, servers start a few at a time. Events wait until their server has started, and a command in a DM may get `This server is still starting. Try again in a moment`

## Container images and hosting options

Multi-arch container images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry:

- **Bot:** `ghcr.io/neontechspace/neonflux-bot:nightly` (non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`, `/var/cache/neonflux` cache folder, no HTTP port)
- **Dashboard (optional):** `ghcr.io/neontechspace/neonflux-dashboard:nightly` (non-root UID 1000, port `3000`, `HOST=0.0.0.0`, `PORT=3000`, read-only rootfs with `tmpfs: [/tmp]`)
- **Backend:** No NeonFlux backend container image exists. Push `projects/backend/convex/` into self-hosted Convex (`ghcr.io/get-convex/convex-backend:latest` and `ghcr.io/get-convex/convex-dashboard:latest`) or Convex Cloud via `pnpm run deploy:prod`

The tags above identify the example repositories. Record the exact digests used, including the Convex images for a self-hosted deployment

See [Docker Compose](./docker-compose.md), [Portainer](./portainer.md) or [Managed cloud](./managed-cloud.md) for complete hosting setups
