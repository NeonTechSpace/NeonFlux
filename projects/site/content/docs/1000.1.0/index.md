---
title: NeonFlux docs
description: Setup guides, command reference and self-hosting instructions for NeonFlux, an open-source Fluxer bot for one community or many
---

## Running a server

NeonFlux is already in the server. Send these in a staff channel:

1. `!setup` shows what is on and what still needs a step
2. `!welcome set #welcome Hello!` greets everyone who joins from now on
3. `!health permissions` names each permission NeonFlux lacks

[First steps](./features/first-steps.md) covers what to turn on next, permissions, the prefix and the dashboard

## Being a member

Send these in any channel, or `!mydata` in a direct message with the bot:

1. `!help` lists the commands a member can use
2. `!ticket open` asks staff for help in private
3. `!mydata` shows everything stored about the sender, in a direct message

[All commands](./commands.md) lists the rest, with who may use each one

## Hosting the bot

One computer is enough:

1. [Docker Compose](./self-hosting/docker-compose.md) sets everything up on it and needs no account besides Fluxer
2. [Other ways](./self-hosting/overview.md) use Portainer, cloud accounts or the source code
3. `!ping` answers `Pong!` once it runs

## When something is wrong

- `!health` tells whether NeonFlux reaches Fluxer and its data
- `!recovery` counts what failed or waits for a decision, by area
- [Keeping it running](./self-hosting/keeping-it-running.md) covers updates, logs and restarts
