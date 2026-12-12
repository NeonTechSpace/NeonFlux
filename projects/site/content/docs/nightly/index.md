---
title: NeonFlux docs
description: Setup guides, command reference and self-hosting instructions for NeonFlux, an open-source Fluxer bot for one community or many
---

NeonFlux is an open-source Fluxer bot backed by Convex and an optional web dashboard. Most features stay off until enabled, so staff turn on only what the server needs

For a new installation, [choose a hosting route](./self-hosting/overview.md). For an existing bot, use the dashboard address supplied by its operator or follow [First steps](./features/first-steps.md) in chat

## First commands

Send these commands in a staff channel before changing settings:

1. `!help` lists the available commands
2. `!setup` shows what is on, what is missing and what is off
3. `!setup tickets`, or any other feature name, shows that feature's next step
4. `!health permissions` names any permission NeonFlux lacks

Start with [First steps](./features/first-steps.md) for permissions, the command prefix and connecting the dashboard

## Safety and moderation

- [Moderation](./features/moderation.md): Warnings, timeouts, kicks, bans, cases, appeals and DEFCON
- [Automod](./features/automod.md): Spam, mention floods, bad links and blocked words with dry run
- [Verification](./features/verification.md): Rules acceptance and an optional browser challenge
- [Security alerts](./features/security-alerts.md): Alerts for invites, bots, webhooks, risky permissions and lookalike names
- [Server-wide lockdown](./features/lockdown.md): Halt posting across server channels and restore permissions later
- [Anti-nuke](./features/anti-nuke.md): Detect rapid destructive bursts and strip roles automatically
- [Jail](./features/jail.md): Isolate a member in one channel and restore stored roles on release
- [Bot-only staff rights](./features/staff-rights.md): Rate-limited staff rights through NeonFlux without native permissions

## Members and onboarding

- [Welcome and goodbye](./features/welcome.md): Join greetings, farewells, newcomer checklists and starter roles
- [Roles](./features/roles.md): Reaction panels, web role picker, autoroles and timed roles
- [Showcases and profiles](./features/profiles.md): Member dashboard profiles and showcase posts in chat
- [Birthdays and anniversaries](./features/birthdays.md): Opt-in DM enrollment for birthday and join-anniversary posts

## Support and feedback

- [Tickets](./features/tickets.md): Private support channels with prompts, saved replies and transcripts
- [Forum help desk](./features/help-desk.md): Forum welcome notes, saved answers and solved-tag closure
- [Suggestions](./features/suggestions.md): Numbered idea cards with voting and public staff statuses

## Community and activity

- [Leveling](./features/leveling.md): Chat XP, rank cards, leaderboards and level reward roles
- [Events](./features/events.md): Repeating event cards with seats, waitlists, reminders and RSVPs
- [Personal reminders](./features/reminders.md): Private timed reminders delivered by direct message
- [Giveaways](./features/giveaways.md): Reaction-entry giveaways with cryptographic draws and rerolls
- [Boards](./features/boards.md): Starboards, clownboards and custom reaction repost channels
- [Messages](./features/messages.md): Saved drafts, templates, embeds and scheduled posts
- [Voice](./features/voice.md): Temporary voice rooms from generators with room controls
- [Looking for group](./features/looking-for-group.md): Activity cards that open a private voice room once full
- [Stream alerts](./features/stream-alerts.md): Push webhook alerts for YouTube uploads and Twitch streams
- [Free games](./features/free-games.md): Current and new PC giveaways from Epic Games Store and Steam
- [Bluesky and X feeds](./features/feeds.md): Channel posts from followed Bluesky and optional X accounts

## Server tools

- [Custom responses](./features/custom-responses.md): Custom commands, autoresponders, prefix, nickname and AFK notices
- [Command rules](./features/command-rules.md): Limit built-in commands to chosen channels or roles
- [Logs](./features/logs.md): Category-routed server logs and the settings audit log
- [Cleanup](./features/cleanup.md): Delete unpinned messages past a per-channel age limit
- [Sticky messages](./features/sticky-messages.md): Channel-bottom notes, sidebar dashboard link and member list order
- [Counter channels](./features/counters.md): Live server member and role counts in channel names
- [Backup](./features/backup.md): Encrypted settings snapshots, restore previews and readable exports
- [Analytics](./features/analytics.md): Aggregate join, leave, checklist and hourly message counts
- [Structure editor](./features/structure-editor.md): Rename and reorder categories and channels on the dashboard
- [MCP access](./features/mcp.md): Scoped, revocable per-server tokens for MCP AI clients
- [Your data](./features/your-data.md): Direct-message commands to inspect, export and delete personal data

## Self-hosting

Self-hosting runs a Convex backend, the bot process and optionally the web dashboard:

- [Overview](./self-hosting/overview.md): Plain-language glossary, hosting route comparison and setup order
- [Docker Compose](./self-hosting/docker-compose.md): Full self-hosting with GHCR images and self-hosted Convex
- [Portainer](./self-hosting/portainer.md): Browser-managed full self-hosting with Portainer Stacks and GHCR images
- [Managed cloud](./self-hosting/managed-cloud.md): Hosted setup with Convex Cloud, Railway and Cloudflare Workers
- [Backend](./self-hosting/backend.md): Convex Cloud or self-hosted Convex setup, secrets and function deployment
- [Bot](./self-hosting/bot.md): Fluxer bot application, invite link, environment variables and startup logs
- [Dashboard](./self-hosting/dashboard.md): Fluxer OAuth, local testing, Cloudflare Workers and containers
- [Server modes](./self-hosting/server-modes.md): Single mode for one community or multi mode for many
- [Optional services](./self-hosting/optional-services.md): Turnstile, YouTube and Twitch webhooks, X feeds, backups and bill guard
- [Keeping it running](./self-hosting/keeping-it-running.md): Update order, logs, secret hygiene, restarts and GHCR images

## When something is wrong

- `!health` reports whether NeonFlux reaches Fluxer and Convex
- `!recovery` counts failed or pending actions by area
