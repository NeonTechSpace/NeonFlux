---
title: Optional services
description: Turn on YouTube, Twitch and X alerts, encrypted backup files, Cloudflare Turnstile for verification and a monthly budget for a NeonFlux installation
---

NeonFlux runs without any of these. Each one stays off until its settings are there, and everything else keeps working

| Service                                  | What it adds                                                  | Set in                 |
| ---------------------------------------- | ------------------------------------------------------------- | ---------------------- |
| [YouTube alerts](#youtube-alerts)        | Posts about new uploads                                       | Database               |
| [Twitch alerts](#twitch-alerts)          | Posts when a streamer goes live                               | Database               |
| [X feeds](#x-feeds)                      | New posts of X accounts. Bluesky and free games need nothing  | Database               |
| [Backup key](#backup-key)                | Backup files that the server owner can make and restore       | Bot                    |
| [Turnstile](#turnstile-for-verification) | A second check by Cloudflare in front of the web check        | Dashboard and database |
| [Bill guard budget](#bill-guard-budget)  | Pauses optional work before a monthly number of calls is over | Database               |

The commands run in `NeonFlux/projects`. Settings in the database can also be made under **Settings**, **Environment Variables** in Convex. They count at once, without a restart

## YouTube alerts

[YouTube alerts](../features/stream-alerts.md) need no key from YouTube. On Convex Cloud, one command is enough. Self-hosted Convex needs [a public address](#callback-address) first, since YouTube calls it when a video is out

1. Run the command below
2. In the server, follow a channel as [the guide](../features/stream-alerts.md) shows
3. Send `!youtube status`. It shows whether the channel is connected, which can take a few minutes

```sh
pnpm --dir backend exec convex env set NEONFLUX_WEBSUB_HUB_URL https://pubsubhubbub.appspot.com/subscribe
```

Without it, `!youtube add` answers that YouTube alerts are not available

## Twitch alerts

[Twitch alerts](../features/stream-alerts.md) use an application at Twitch. Self-hosted Convex needs [a public address](#callback-address) first

1. Register an application in the [Twitch developer console](https://dev.twitch.tv/console/apps), and copy its client ID and client secret
2. Run the block below. Each line asks for one of the two
3. In the server, follow a streamer as [the guide](../features/stream-alerts.md) shows

```sh
pnpm --dir backend exec convex env set NEONFLUX_TWITCH_CLIENT_ID
pnpm --dir backend exec convex env set NEONFLUX_TWITCH_CLIENT_SECRET
```

Both stay in the database and never reach the bot or a browser. Without them, `!twitch add` answers that Twitch alerts are not available

## Callback address

YouTube and Twitch report news by calling the database at a public HTTPS address

- **Convex Cloud** has such an address already, the one that ends in `.convex.site`
- **Self-hosted Convex** listens for these calls on port 3211. A third name, such as `convex-site.example.com`, has to lead there through the web server that provides HTTPS

```caddy
convex-site.example.com {
    reverse_proxy 127.0.0.1:3211
}
```

`CONVEX_SITE_ORIGIN=https://convex-site.example.com` in the file `.env` next to `docker-compose.yml`, or among the stack's variables, tells Convex its own address. `docker compose up -d` then renews the database and the bot

`NEONFLUX_WEBSUB_CALLBACK_BASE` in the database names another address for both services, such as a domain of its own. It is an HTTPS address without a path, and Twitch accepts only the usual port 443

## X feeds

[Bluesky feeds and free games](../features/feeds.md) need nothing here. X needs a paid key for its API, and X charges for every post it hands out

> **Not tested against X itself:** X feeds have only run against a local copy of X's published description

1. Run the command below. It asks for the key, which X calls a bearer token
2. In the server, follow an account as [the guide](../features/feeds.md) shows

```sh
pnpm --dir backend exec convex env set NEONFLUX_X_BEARER_TOKEN
```

Two more settings keep the costs down, both optional:

- `NEONFLUX_X_MONTHLY_POST_READS` ends reading for the month after that many posts, 5,000 by default. Looking up an account counts as two
- `NEONFLUX_X_POLL_MINUTES` sets how many minutes lie between two looks at an account, 30 by default and at least 5

`NEONFLUX_FEED_SOURCE_LIMIT` limits how many accounts and shops this installation follows in all servers together, 1,000 by default

## Backup key

The key encrypts [backup files](../features/backup.md). NeonFlux never makes one by itself, and it never leaves the bot

1. With Docker Compose, run the block below once. It adds a new key to `bot/.env` and starts the bot with it. A second run would replace the key
2. Copy the line `NEONFLUX_BACKUP_KEY` from `bot/.env` to a safe place off this computer
3. Look at the log. The line `NeonFlux started` now ends with `backup key set`

```sh
echo "NEONFLUX_BACKUP_KEY=$(openssl rand -base64 32)" >> bot/.env
docker compose up -d --no-deps --force-recreate bot
```

With Portainer or a cloud host, `openssl rand -base64 32` prints a key for the variable of the same name

> **Warning:** Without this key, nobody can open the backup files made with it. With a changed key, older files open only after the old one is back

The key opens the files of every server the bot serves, so it is not given to server owners. It has to differ from the other secrets, and it is kept apart from the files

## Turnstile for verification

The [web check of verification](../features/verification.md) works without this. [Turnstile](https://www.cloudflare.com/products/turnstile/) adds a check by Cloudflare before it, for which the visitor's browser loads a script from Cloudflare and sends it data

1. On Cloudflare, add a Turnstile widget for the dashboard's name, such as `dashboard.example.com`. It has a site key and a secret key
2. Add the site key as `TURNSTILE_SITE_KEY` to the settings [of the dashboard](./dashboard.md#settings), and start the dashboard with it
3. Run the command below. It asks for the secret key

```sh
pnpm --dir backend exec convex env set TURNSTILE_SECRET_KEY
```

From then on, the web check asks Cloudflare in every server. One server leaves it out with `!verify cloudflare off`, or with **Ask Cloudflare too** in **Welcome**, **Verification** on the dashboard. Both keys have to be there and belong together: With the secret key alone, members cannot start the check

A token counts only from the name in `NEONFLUX_WEBSITE_URL`. `TURNSTILE_HOSTNAMES` in the database replaces that name with a list, separated by commas, in small letters and without `https://`, port or path. It has to include the dashboard's own name

## Bill guard budget

Convex charges by the number of calls. The bill guard counts the calls the bot causes in a month, and pauses optional work before a budget is used up. Without a budget, it only counts

1. Run the command below. It asks for the budget, a whole number of calls such as `900000`. It counts calls, not money, so the plan's price for each call turns one into the other
2. Look at the bot's log after its next start. It says `Backend budget: normal`

```sh
pnpm --dir backend exec convex env set NEONFLUX_MONTHLY_CALL_BUDGET
```

| Used so far | What happens                                                                       |
| ----------- | ---------------------------------------------------------------------------------- |
| Under 65%   | Everything runs                                                                    |
| From 65%    | The bot writes one warning a month to its log                                      |
| From 90%    | Optional work pauses in every server until the next month (UTC) or a higher budget |

- **Optional work:** Clearing AFK statuses and naming members who are away, custom commands, automatic replies, XP, statistics, sticky messages, help desk reminders, logged webhook posts, their edits and deletions, board posts, and reading Bluesky and X
- **Never paused:** Moderation, automod, built-in commands, DEFCON and work in the background
- **Another warning share:** `NEONFLUX_BUDGET_WARNING_SHARE` sets it above 0 and below 0.9, 0.65 by default. It needs a budget
- **A higher budget** counts within five minutes
- **A wrong value** pauses optional work too, and the logs of Convex name the setting

The count leaves out the dashboard, jobs Convex starts by itself and calls from YouTube and Twitch, so the budget should lie below what the plan allows. A spending limit at Convex that switches the deployment off stops moderation as well. It belongs far above this budget, as a last resort
