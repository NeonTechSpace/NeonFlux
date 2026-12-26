---
title: Dashboard
searchTitle: Set up the web dashboard
description: Open the NeonFlux dashboard on one computer, publish it with HTTPS or on Cloudflare Workers, set every website variable and fix sign-in problems
---

The dashboard is a website for settings, the role picker, member profiles and the web check of verification. Bot and database have to run first. Staff can set up everything in chat without it, except that [verification](../features/verification.md) needs it for the check

To publish it, [Docker Compose](./docker-compose.md#optional-the-web-dashboard), [Portainer](./portainer.md#optional-the-web-dashboard) and [Managed cloud](./managed-cloud.md#optional-the-web-dashboard) each have the steps for their setup

## On the same computer

This needs no domain, and the dashboard then opens only in a browser on that computer. The blocks run in `NeonFlux/projects`, after [Docker Compose](./docker-compose.md) is set up

1. In Fluxer, open the application under **Applications**, choose **Add redirect** and enter `http://localhost:3000/auth/fluxer/callback`. Save, choose **Regenerate** next to **Client secret** and copy the new one, since Fluxer shows it only then
2. Run the first block. Its last line asks for the application ID
3. Run the second block. It asks for the client secret
4. Run the third block and open `http://localhost:3000`

```sh
pnpm --dir backend exec convex env set \
  NEONFLUX_SESSION_ENCRYPTION_KEY "$(openssl rand -hex 32)"
pnpm --dir backend exec convex env set NEONFLUX_WEBSITE_URL http://localhost:3000
pnpm --dir backend exec convex env set FLUXER_CLIENT_ID
```

```sh
printf 'Client secret: ' && read -r secret &&
  printf '%s\n' CONVEX_URL=http://127.0.0.1:3210 "FLUXER_CLIENT_SECRET=$secret" "WEB_SESSION_SECRET=$(openssl rand -hex 32)" > web/.env
```

```sh
docker compose restart bot
pnpm run dev:web
```

After signing in with Fluxer, the server's **Home** opens. The dashboard runs as long as this terminal is open. Links that NeonFlux posts lead to `localhost` too, so they work for nobody else

## Settings

They stand in `web/.env`, or among the variables of the stack, the Worker or the container host

| Variable               | Value                                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONVEX_URL`           | Always needed. The address of the database. The browser of every visitor uses it too, so a public dashboard needs the public HTTPS address                                               |
| `FLUXER_CLIENT_SECRET` | Always needed. The client secret of the same Fluxer application as the bot                                                                                                               |
| `WEB_SESSION_SECRET`   | Always needed. A random secret of at least 32 characters that protects the sign-in cookies                                                                                               |
| `TRUST_PROXY`          | `forwarded` behind Caddy, Nginx Proxy Manager or Traefik, `cloudflare` behind Cloudflare Tunnel. On Cloudflare Workers `cloudflare` is the default. Rate limits for each visitor need it |
| `NEONFLUX_WEBSITE_URL` | The public HTTPS address. It makes browsers insist on HTTPS from the first answer on, before the database was asked                                                                      |
| `TURNSTILE_SITE_KEY`   | Only with [Turnstile](./optional-services.md#turnstile-for-verification)                                                                                                                 |
| `PORT`                 | The port of the Node.js server and the image, 3000 by default                                                                                                                            |

Three more live [in the database](./backend.md#settings): `NEONFLUX_WEBSITE_URL`, `FLUXER_CLIENT_ID` and `NEONFLUX_SESSION_ENCRYPTION_KEY`. The dashboard reads the first two once, so it is restarted after a change to them, and so is the bot

- The dashboard needs an address of its own and always sits at its root, such as `https://dashboard.example.com`
- The address in the database, the address in the browser and the one registered in Fluxer have to be the same. In Fluxer, `/auth/fluxer/callback` follows it
- No secret belongs in a variable that starts with `VITE_`, since those become public
- After a change in `web/.env`, `docker compose --profile dashboard up -d --no-deps --force-recreate dashboard` starts the container with the new values. A plain restart keeps the old ones

## When sign-in does not work

`https://dashboard.example.com/api/readyz` answers `{"ready":true}` once the settings are complete and the database can be reached

| What shows                                                  | What to do                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Sign-in is not set up right on this site`                  | A setting is missing or wrong. The log of the dashboard names its own ones, and the logs of Convex the others. A `FLUXER_CLIENT_SECRET` of another application than `FLUXER_CLIENT_ID` shows this too                                      |
| `Sign-in works only at the dashboard's own address`         | It was opened at another address than `NEONFLUX_WEBSITE_URL` in the database, and signing in goes on at the right one. When it comes back every time, that address is wrong, or the web server in front does not pass on the `Host` header |
| Fluxer refuses the redirect                                 | The address with `/auth/fluxer/callback` is not among the application's **Redirect URIs**, or differs in a letter                                                                                                                          |
| The page opens but keeps loading or says that it is offline | The browser does not reach `CONVEX_URL`. The web server in front has to allow WebSockets for that name, and the address must be the public one                                                                                             |
| The container stays `unhealthy`                             | From inside the container, the public name of Convex has to lead to the server too. Some home routers refuse the way out and back in, which an entry for the name in the local DNS solves                                                  |
| Links from the bot lack the dashboard or lead elsewhere     | The bot was not restarted after `NEONFLUX_WEBSITE_URL` changed                                                                                                                                                                             |

## Behind a web server

The dashboard listens on port 3000. A web server in front provides HTTPS and passes on the `Host` header and `X-Forwarded-Proto: https`. Caddy does so by itself:

```caddy
dashboard.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Browsers remember for a year that this address needs HTTPS. Other names below it are not affected

- **Finished image:** `ghcr.io/neontechspace/neonflux-dashboard`, with [either Compose file](./docker-compose.md#what-the-compose-file-starts) as `docker compose --profile dashboard up -d`
- **From the source:** `pnpm --filter @neonflux/web run build`, then `pnpm --filter @neonflux/web run start`. It reads `web/.env`

## Cloudflare Workers

`pnpm --filter @neonflux/web run build:cloudflare` builds the Worker, and `pnpm --dir web dlx wrangler deploy` publishes it. [Managed cloud](./managed-cloud.md#optional-the-web-dashboard) has every step

- **From a repository:** In place of the two commands, a Worker can be connected to a copy of the NeonFlux repository on GitHub. The root directory is `projects`, and the two commands are the build command and the deploy command
- **A Worker for tests:** `CLOUDFLARE_WORKER_NAME=neonflux-dashboard-staging` in front of the build command gives the Worker that name and leaves the other one alone
- **Kept settings:** A new version keeps the variables set on Cloudflare. The Worker answers only on its own domain, not on `workers.dev` or preview addresses
- **Rate limits:** Each copy of a Worker counts on its own. A rate limiting rule for `/auth/*` and `/api/*` in the domain's security settings counts for all copies at a location of Cloudflare together. The web check of verification sends up to 150 requests a minute for each member who plays, so the rule has to leave room for that

## Change the session secret

`WEB_SESSION_SECRET` protects the cookie that renews a sign-in. After a change, everyone signs in again once their current sign-in with Fluxer runs out. A change of `NEONFLUX_SESSION_ENCRYPTION_KEY` in the database signs everyone out at once
