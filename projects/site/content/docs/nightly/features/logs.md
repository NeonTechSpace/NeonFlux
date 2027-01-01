---
title: Logs
searchTitle: Set up server logs on Fluxer
description: Route Fluxer member, message, role, channel and audit events to staff log channels by category, and review every NeonFlux setting change in the log
---

Logs post what happens in the server to channels staff pick: Joins, edited and deleted messages, changed roles and channels, and [moderation](./moderation.md) cases. They start off. The dashboard also lists every change to NeonFlux's settings, without any setup

## Set it up

### On the dashboard

1. Open **Protect**, **Logs**
2. Under **One channel for everything**, choose a channel only staff can see
3. Select **Save** in the bar at the bottom. Logs are on

### In chat

1. Send `!logs metadata route messages #staff-logs on`, with a channel only staff can see. Edited and deleted messages go there
2. Send `!logs metadata route members #staff-logs on` for joins and departures. [Other topics](#topics) work the same way
3. Send `!logs metadata module on`. Logs are on, and `!logs metadata status` names a channel NeonFlux cannot post in

## Example

```text
Mod:   !logs metadata route messages #message-log on
Mod:   !logs metadata route members #message-log on
Mod:   !logs metadata event member joined off
Mod:   !logs metadata module on
Mod:   !logs metadata status
```

Edited and deleted messages and departures now post to `#message-log`. Joins do not, because that one event is off

## Topics

Each topic can have a channel of its own. On the dashboard, **A channel for each topic** shows one field for each, and the first channel saved there turns logs on too

| Topic        | Name on the dashboard, and what it holds                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messages`   | **Edited and deleted messages**: Message edits, deletions and pins                                                                                                              |
| `members`    | **Members who join, leave or change**: Joins, departures, new names and roles, and prunes                                                                                       |
| `server`     | **Changed channels, roles and settings**: Role, channel, thread, stage and server changes                                                                                       |
| `voice`      | **Voice channels**: Members who join, leave or move in voice. This fills a channel fast, so **One channel for everything** leaves it out until **Voice channels too** is ticked |
| `moderation` | **Cases, kicks and bans**: NeonFlux's cases and appeals, and kicks and bans made in Fluxer                                                                                      |
| `security`   | **Alerts and invite codes, for staff only**: [Security alerts](./security-alerts.md), and notices of the lockdown, anti-nuke, jail and staff rights                             |
| `bot-config` | **Changes to NeonFlux**: Changed moderation, log and security settings                                                                                                          |
| `bot-health` | **Problems of NeonFlux**: Failed posts and lost connections                                                                                                                     |

`!logs channel #mod-log` is the short way to set `moderation`, and works even while the other logs are off. The older names `membership`, `resources`, `settings` and `operations` still work

`!logs metadata route audit #channel on` sends everything Fluxer's activity log records to one channel, instead of each entry to its topic

## Choose channels and events

**Which channels.** Edits and deletions come from every channel at first. `!logs metadata channels all <IDs>` leaves some out, and `!logs metadata channels <IDs> none` logs only the listed ones. On the dashboard, that is **Channels** under **Which messages**. Ticket channels, log channels and direct messages are never logged

**Which events.** `!logs metadata event member joined off` never logs one event, and `!logs metadata event member joined #joins on` gives it a channel of its own, even while its topic is off. `!logs metadata inherit member joined` undoes both. On the dashboard, that is **Single events**. An event is named by its name in the logs, in any letter case, or by its code, such as `member-add`

**Who hears of a new member.** `!logs metadata join-pings @Jo @Staff` notifies those members and roles in the post about each new member, right when they join and before they verify. `none` stops it. On the dashboard, that is **Notify when someone joins** under **New members**. It notifies at most once a minute, so a flood of joins stays quiet, and only while joins are logged

**Webhooks.** Edits and deletions of webhook messages are logged with the webhook's name. `!logs metadata webhook-posts on`, or **New posts by webhooks too**, also logs what webhooks post

## What a post shows

- An edit shows the author, a link, and the text before and after. A deletion shows the author, the text and the attachments
- A changed member, role, channel or server shows each value before and after
- A change posts once, with who made it, when Fluxer's audit log says so right away and both go to the same channel
- Mentions notify nobody, apart from [who hears of a new member](#choose-channels-and-events), and times appear in each reader's own timezone
- Values whose names look like tokens, secrets or passwords are left out
- Each topic has its own color, and the darkest shade marks something destructive

The earlier text of an edited message shows only when NeonFlux still knows the message. It keeps the last 10,000 messages of all its servers in memory, and only for servers that log messages. A message from before the bot started has no earlier text

## Audit log

The dashboard lists every change made to NeonFlux in **Run**, **History**, **Changes**, newest first, whether it came from the dashboard, chat, an AI assistant, a preset, a backup or NeonFlux itself. An entry says who changed what and when, and opens to show each value before and after. Filters narrow the list to one kind, one feature, one source or everything up to a day

It also records moderation cases, views of private cases, saved channel orders, downloads of the server's data, restores, and when a member deletes their own data. Cases show without the member and the reason until someone who may read them selects **Show private cases**. A member's deletion shows only features and counts. Entries are kept for 180 days

## How it works

- A post that could not be sent for a known reason, such as Fluxer's rate limit, is tried again, up to three times in all. One with an unknown result is never sent again, and `!logs delivery reconcile <record>` checks it
- When a log channel is deleted, its posts fail until the topic or event gets another channel
- When NeonFlux may not post in a log channel, its posts wait and **Run**, **History**, **Problems** on the dashboard names the channel. They follow within half an hour after the permission is back
- Turning logs off keeps what is stored, and turning them on again can deliver what waited
- At DEFCON 1, posts wait
- Each log channel has a responsible admin, called the owner in chat. That is whoever sent the command, or the server owner on the dashboard. That person must be able to view the channel, send messages and read its history

NeonFlux needs View channel, Send messages, Embed links and Read message history in each log channel

## Commands

These need the server owner or an Administrator, and settings are changed in a server channel. Lists of events and records arrive by DM, since they can hold text from channels the reader's channel should not show. On the dashboard, Manage community is enough

| Command                                                            | What it does                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------ |
| `!logs metadata status`                                            | Shows whether logs are on, and any channel it cannot post in |
| `!logs metadata module on\|off`                                    | Turns logs on or off                                         |
| `!logs metadata route <topic> <channel> [owner] on\|off`           | Sends a topic to a channel                                   |
| `!logs metadata categories`                                        | Shows where each topic posts                                 |
| `!logs metadata clear <topic>`                                     | Stops sending a topic                                        |
| `!logs channel #channel\|off`                                      | Sets the channel for moderation cases                        |
| `!logs metadata event <event> <channel> [owner] on`                | Sends one event to its own channel                           |
| `!logs metadata event <event> off`                                 | Never logs one event                                         |
| `!logs metadata inherit <event>`                                   | Lets an event follow its topic again                         |
| `!logs metadata overrides [next]`                                  | Lists events that do not follow their topic                  |
| `!logs metadata channels all [excluded-IDs]`                       | Logs messages from every channel except the excluded ones    |
| `!logs metadata channels <channel-IDs\|none> <excluded-IDs\|none>` | Logs messages from only these channels                       |
| `!logs metadata channels add\|remove <channel-IDs>`                | Changes the listed channels                                  |
| `!logs metadata exclude add\|remove <channel-IDs>`                 | Changes the excluded channels                                |
| `!logs metadata webhook-posts on\|off`                             | Also logs what webhooks post. Off by default                 |
| `!logs metadata join-pings <@members and @roles>\|none`            | Chooses who a new member's post notifies                     |
| `!logs events list [next]`                                         | Lists recent logged events                                   |
| `!logs events show <record>`                                       | Shows one logged event                                       |
| `!logs delivery show\|reconcile <record>`                          | Shows a log post's delivery, or checks an unconfirmed one    |
| `!logs metadata forget <record> confirm`                           | Removes a stored record                                      |
| `!logs counters`                                                   | Shows open tickets, stored records and waiting posts         |

Staff with the `cases` [area](./moderation.md#who-may-do-what) can check the posts of moderation cases:

| Command                                  | Who   | What it does                                          |
| ---------------------------------------- | ----- | ----------------------------------------------------- |
| `!logs list [next]`, `!logs show <case>` | Staff | Lists recent cases with their log post, or shows one  |
| `!logs recover <case>`                   | Staff | The same as `!mod recover`, for an unconfirmed action |

## Limits

- Up to 10,000 records per server, with the oldest removed first. Records expire after 30 days
- Up to 500 channels in the list of logged channels, and 500 in the excluded ones
- Message text up to 4,000 characters per side, and up to 10 attachment names and links per record
- A deletion of another bot's message is not logged, since a deletion does not say who wrote it
- A bulk deletion counts webhook messages but names no webhook
- Webhook edits and deletions together are recorded up to 30 at once and then one a minute. Webhook posts are recorded up to 30 at once and then 30 a minute
- Edits made while the bot had no connection to Fluxer can be missed
- A post too long for one message shortens its texts
