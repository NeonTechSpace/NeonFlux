---
title: Managed cloud
searchTitle: Host a Fluxer bot in the cloud
description: Run NeonFlux without a computer of its own, with the database on Convex Cloud, the bot on Railway and the optional dashboard on Cloudflare Workers
---

Nothing has to stay on at home with this route. Convex Cloud holds the data, Railway runs the bot and Cloudflare Workers can serve the dashboard. Each is a company with an account and prices of its own. With a computer that stays on, [Docker Compose](./docker-compose.md) needs none of them

## What is needed

- Accounts at [Convex](https://dashboard.convex.dev) and [Railway](https://railway.com)
- A computer with [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/en/download) 26 and pnpm 12 (`npm install --global pnpm@12`). It loads NeonFlux into the database during setup and updates, and can be off the rest of the time
- A Fluxer account that has Manage community in the server

## 1. Create the bot in Fluxer

1. In Fluxer, open **User settings**, **Applications** and choose **Create application**
2. Copy the **Bot token** and keep it private. Fluxer shows it only now, and **Regenerate** makes a new one
3. Copy the **Application ID**
4. Right-click the server's icon and choose **Copy community ID**. This is the server ID that step 2 asks for
5. Open the link below with the application ID in place of `APPLICATION_ID`, and choose the server

```text
https://fluxer.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=9008694797888758
```

The bot is now in the server's member list, still offline

## 2. Set up the database

1. Make a random secret with the command below and keep it at hand. The database and the bot both get it
2. On [dashboard.convex.dev](https://dashboard.convex.dev), create a project and open its **Production** deployment
3. In **Settings**, **Environment Variables**, add the two variables from the table
4. In **Settings**, **URL & Deploy Key**, copy the **Deployment URL**, which ends in `.convex.cloud`. The bot needs it in step 4. The address that ends in `.convex.site` is another one, which the bot refuses
5. On the same page, create a **Deploy Key**. Step 3 needs it

```sh
node -p "crypto.randomBytes(32).toString('hex')"
```

| Variable                  | Value                                                 |
| ------------------------- | ----------------------------------------------------- |
| `NEONFLUX_BOT_API_SECRET` | The random secret, without a space before or after it |
| `NEONFLUX_SERVER_ID`      | The server ID from step 1                             |

A bot for many servers has no server ID, see [Server modes](./server-modes.md). [A call budget](./optional-services.md#bill-guard-budget) keeps optional work from running up the Convex bill

## 3. Load NeonFlux into the database

1. Open [the bot's packages](https://github.com/NeonTechSpace/NeonFlux/pkgs/container/neonflux-bot). The version tagged `nightly` also has a tag that starts with `sha-`, such as `sha-1a2b3c4`. The part after `sha-` names the code it was built from
2. Run the block below, with that part in place of `REVISION`
3. Open `backend/.env.local` in a text editor, put the deploy key right after `CONVEX_DEPLOY_KEY=` and save
4. Run the last block

```sh
git clone https://github.com/NeonTechSpace/NeonFlux
cd NeonFlux/projects
git checkout REVISION
cp backend/.env.example backend/.env.local
```

```sh
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

It ends with `Deployed Convex functions to` and the Deployment URL

## 4. Start the bot on Railway

1. On [Railway](https://railway.com), choose **New Project**, **Deploy a Docker Image** and enter the image below, with the same part in place of `REVISION`
2. In the service's **Variables**, add the three variables from the table
3. In **Settings**, leave the public domain off, since nothing has to reach the bot from outside. A **Region** near the Convex deployment makes it answer faster
4. Deploy, and open the logs of the deployment

```text
ghcr.io/neontechspace/neonflux-bot:sha-REVISION
```

| Variable                  | Value                                        |
| ------------------------- | -------------------------------------------- |
| `FLUXER_BOT_TOKEN`        | The bot token from step 1                    |
| `CONVEX_URL`              | The Deployment URL that ends `.convex.cloud` |
| `NEONFLUX_BOT_API_SECRET` | The same random secret as in step 2          |

After a few seconds the logs say `NeonFlux started in single mode for server`. Send `!ping` in the server, and it answers `Pong!`

[First steps](../features/first-steps.md) turns on the first feature

## When a step fails

| What shows                                                   | What to do                                                                                                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run deploy:prod` refuses the key or asks to log in     | `CONVEX_DEPLOY_KEY` in `backend/.env.local` is empty, incomplete or of another deployment. A key of a **Development** deployment works with `pnpm run deploy:dev` |
| `Fluxer rejected the bot token`                              | The token is incomplete or was replaced. Correct it on Railway and deploy again                                                                                   |
| `Set CONVEX_URL to the Convex deployment URL`                | The address ends in `.convex.site` or has a path. Copy the Deployment URL again                                                                                   |
| `Remove NEONFLUX_SERVER_ID` or `Remove NEONFLUX_SERVER_MODE` | These belong on Convex only. Remove them from Railway                                                                                                             |
| `The backend refused the bot's key`                          | `NEONFLUX_BOT_API_SECRET` differs between Convex and Railway, or has a space around it                                                                            |
| `The backend is not configured`                              | A variable of step 2 is missing or wrong. The **Logs** of the Convex deployment name it                                                                           |
| `Deploy the backend and the bot from the same version`       | The two parts named `REVISION` differ. Use the same one in step 3 and step 4                                                                                      |
| `NeonFlux is not in server`                                  | The bot was not invited, or the server ID on Convex is another one. Correct it and restart the service                                                            |
| The logs look right, but `!ping` gets no answer              | NeonFlux may lack a permission in that channel, see [First steps](../features/first-steps.md#when-neonflux-does-not-answer)                                       |

[The bot guide](./bot.md#common-startup-failures) lists every message

## Optional: The web dashboard

It runs on [Cloudflare Workers](https://dash.cloudflare.com) under a domain that Cloudflare manages, here `dashboard.example.com`

1. In Fluxer, open the application under **Applications**, choose **Add redirect** and enter `https://dashboard.example.com/auth/fluxer/callback`. Save, choose **Regenerate** next to **Client secret** and copy the new one, since Fluxer shows it only then
2. On Convex, add the three variables of the first table below in **Settings**, **Environment Variables**
3. In `NeonFlux/projects`, run the block below. The first time, it asks to sign in to Cloudflare in the browser
4. On Cloudflare, open the Worker `neonflux-dashboard`. In **Settings**, **Variables and Secrets**, add the variables of the second table
5. In **Settings**, **Domains & Routes**, add `dashboard.example.com` as a custom domain
6. Restart the bot on Railway, so that it learns the address

```sh
pnpm --filter @neonflux/web run build:cloudflare
pnpm --dir web dlx wrangler deploy
```

| On Convex                         | Value                                               |
| --------------------------------- | --------------------------------------------------- |
| `FLUXER_CLIENT_ID`                | The application ID from step 1                      |
| `NEONFLUX_WEBSITE_URL`            | `https://dashboard.example.com`                     |
| `NEONFLUX_SESSION_ENCRYPTION_KEY` | A new random secret from the same command as before |

| On Cloudflare          | Type   | Value                                                                    |
| ---------------------- | ------ | ------------------------------------------------------------------------ |
| `CONVEX_URL`           | Text   | The Deployment URL that ends `.convex.cloud`                             |
| `FLUXER_CLIENT_SECRET` | Secret | The client secret from Fluxer                                            |
| `WEB_SESSION_SECRET`   | Secret | Another new random secret                                                |
| `TRUST_PROXY`          | Text   | `cloudflare`                                                             |
| `NEONFLUX_WEBSITE_URL` | Text   | `https://dashboard.example.com`                                          |
| `TURNSTILE_SITE_KEY`   | Text   | Only with [Turnstile](./optional-services.md#turnstile-for-verification) |

Then `https://dashboard.example.com` offers to sign in with Fluxer and opens the server's **Home**. When it does not, [the dashboard guide](./dashboard.md#when-sign-in-does-not-work) has the reasons

[Cloudflare Workers](./dashboard.md#cloudflare-workers) in that guide covers deploying from a repository, a separate test Worker and rate limits

## Update

1. Find the new `sha-` tag on [the bot's packages](https://github.com/NeonTechSpace/NeonFlux/pkgs/container/neonflux-bot), as in step 3
2. In `NeonFlux/projects`, run the block below with it in place of `REVISION`
3. On Railway, change the image to the new `sha-` tag and deploy
4. With a dashboard, run the two commands from above again

```sh
git fetch origin
git checkout REVISION
pnpm install --frozen-lockfile
pnpm run deploy:prod
```

[Keeping it running](./keeping-it-running.md#update) explains the order, and backups before an update

## Good to know

- **Fixed images:** A `sha-` tag stays with one version, while `nightly` moves. An image can also be named by its digest, as `ghcr.io/neontechspace/neonflux-bot@sha256:` and the digest
- **Deploy key:** It belongs only in `backend/.env.local`, never into the variables of the deployment
- **Test deployment:** The **Development** deployment of the project has an address, a deploy key and variables of its own, and `pnpm run deploy:dev` loads it
- **Optional values:** `NEONFLUX_CUSTOM_STATUS` and `NEONFLUX_BACKUP_KEY` go into the variables on Railway, see [the bot's settings](./bot.md#settings)
- **Another container host:** Any host that keeps a container running works like Railway. The bot needs no port, runs as user 1000 and can have a read-only file system with a writable `/tmp`
- **Docker instead of Railway:** [docker-compose.example.yml](https://github.com/NeonTechSpace/NeonFlux/blob/main/projects/docker-compose.example.yml) runs the bot on an own computer with Convex Cloud as the database
