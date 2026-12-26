---
title: Questions
searchTitle: Questions about the Fluxer bot
description: Short answers about NeonFlux, from inviting it and what it costs to slash commands, the dashboard, Convex and what it stores about members
---

## Can this bot be invited to a server?

There is no public NeonFlux to invite. Everyone runs their own, for one community or for many servers. [Docker Compose](./self-hosting/docker-compose.md) is the shortest way to one

## Does it work with a self-hosted Fluxer?

Not at the moment. Bot and dashboard connect to Fluxer's own service at fluxer.com. What is self-hosted here is the bot

## What does it cost?

Nothing. The code is free under Apache 2.0. Only the computer or the cloud accounts it runs on may cost money. On Convex Cloud, [the bill guard](./self-hosting/optional-services.md#bill-guard-budget) can pause optional work before a monthly budget runs out

## What is needed to run it?

A Fluxer account, a computer that stays on, and Docker, Git, Node.js and pnpm on it. No other account is needed that way. [Other routes](./self-hosting/overview.md) use Portainer or cloud accounts instead

## Does the computer have to stay on?

Yes. The bot answers only while it runs. After a restart it picks up waiting work such as reminders and scheduled posts, and [some of it is skipped when it comes too late](./self-hosting/keeping-it-running.md#what-happens-on-a-restart)

## Why does NeonFlux not answer?

Most often it lacks a permission in that channel, or the server uses another prefix. [First steps](./features/first-steps.md#when-neonflux-does-not-answer) goes through the reasons. Commands belong in the server's channels, so a direct message that is no command gets one short answer a day

## Are there slash commands?

Fluxer does not let bots register them yet. Commands start with a prefix instead, `!` unless staff changed it. Members who do not know the prefix can mention the bot, as in `@NeonFlux help`

## Is it possible to skip chat commands?

Yes. The [dashboard](./self-hosting/dashboard.md) has the same settings, and a change made in either place shows up in the same history. It works the other way around as well: Staff can run everything from chat, without a dashboard. Only pages made for members, such as the role picker and the web check of verification, need the website

## Does it do anything right after joining?

Very little. It posts one short note, and most features start off. `!setup` shows which ones are on and what the others need. Automod and anti-nuke begin on watch only, so they record what they would have done before they are allowed to act

## What does it keep about members?

Things like levels, warnings and event replies. In a direct message with the bot, any member can see and download it with `!mydata`, and delete most of it. [Your data](./features/your-data.md) lists what stays and why

## Why Convex for the backend?

Convex is the database, and it keeps the dashboard live without page refreshes. It runs on the same computer as the bot or in its own cloud. Its source is public under FSL-1.1-Apache-2.0, which becomes Apache 2.0 after two years

## Is it made by Fluxer?

No. NeonFlux is an independent project and is not affiliated with, endorsed or sponsored by Fluxer
