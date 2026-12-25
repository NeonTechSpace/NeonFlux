---
title: Ways to host NeonFlux
navTitle: Overview
searchTitle: Self-host a Fluxer bot
description: Run an open-source Fluxer bot on one computer with Docker, in Portainer or in the cloud, and see what each way needs before starting
---

NeonFlux is an open-source Fluxer bot that everyone hosts themselves, for one community or for many. It is a bot, a database and, for whoever wants one, a dashboard

## Which way fits

[Docker Compose](./docker-compose.md) is the shortest way. It needs one computer that stays on, no account besides Fluxer and no domain, and most of it is pasted. The dashboard and further services can follow at any time. Every other way runs the same NeonFlux with the same commands

| Way                                   | Fits when                                              | Accounts besides Fluxer                        |
| ------------------------------------- | ------------------------------------------------------ | ---------------------------------------------- |
| [Docker Compose](./docker-compose.md) | A home computer or rented server can stay on           | None                                           |
| [Portainer](./portainer.md)           | Portainer already manages the server                   | None                                           |
| [Managed cloud](./managed-cloud.md)   | Nothing should have to stay on at home                 | Convex and Railway, Cloudflare for a dashboard |
| Source checkout                       | The code is changed, or a host is put together by hand | None, or Convex                                |

A source checkout sets up [the database](./backend.md), [the bot](./bot.md) and [the dashboard](./dashboard.md) one by one. A domain is only needed for a dashboard that other people can open

## What runs

- **The bot** stays connected to Fluxer, answers commands and does the work. It needs no open port
- **The database**, [Convex](https://www.convex.dev), keeps settings, cases, levels and waiting work. It also runs the part of NeonFlux that decides what may be saved. It runs on the same computer or in Convex's own cloud
- **The dashboard** is a website for settings, the role picker, member profiles and the web check of verification. It is optional, since staff can set up everything in chat
- **A web server with HTTPS**, such as Caddy, stands in front of a public dashboard

This website with its guides is not part of an installation

## How the parts fit together

- The bot signs in to Fluxer with the bot token. It reaches the database with a key made from `NEONFLUX_BOT_API_SECRET`, a secret that both share
- The dashboard signs people in through Fluxer and never gets the bot token
- A change made on the dashboard is saved in the database. When it also changes something in Fluxer, the bot does that after checking the rights again
- The database decides which server the bot serves and which address the dashboard has. The bot asks for both when it starts, and refuses to start when `NEONFLUX_SERVER_ID` or `NEONFLUX_SERVER_MODE` stands among its own settings
- NeonFlux has no image for the database part. Its functions are loaded into Convex with `pnpm run deploy:prod`, during setup and after every update
- Bot, dashboard and functions have to come from the same version. Each guide shows how to match them, and [an update](./keeping-it-running.md#update) keeps the order

## Rules for every route

- **Addresses:** `CONVEX_URL` is an HTTPS address, or `http://127.0.0.1` or `http://localhost` with a port. A container name such as `http://convex-backend:3210` stops the bot
- **Secrets:** Each one is random, used for one thing only and kept private. [Keys and secrets](./keeping-it-running.md#keep-keys-and-secrets) lists where each belongs
- **Versions:** Only nightly builds exist today. `nightly` moves with each build, while a `sha-` tag or a digest stays with one version, see [Container images](./keeping-it-running.md#container-images)
- **One server or many:** The bot serves one server unless [multi mode](./server-modes.md) is on
- **Costs on Convex Cloud:** [A call budget](./optional-services.md#bill-guard-budget) pauses optional work before a limit of the provider stops everything

## Where to look things up

| Question                                                           | Guide                                         |
| ------------------------------------------------------------------ | --------------------------------------------- |
| Every setting of the bot, its log and why it does not start        | [Bot](./bot.md)                               |
| Every setting of the database, its keys and addresses              | [Backend](./backend.md)                       |
| Dashboard on one computer, on Cloudflare or behind a web server    | [Dashboard](./dashboard.md)                   |
| One server or many                                                 | [Server modes](./server-modes.md)             |
| Turnstile, YouTube, Twitch and X alerts, backup files, call budget | [Optional services](./optional-services.md)   |
| Updates, backups, logs, secrets and restarts                       | [Keeping it running](./keeping-it-running.md) |
