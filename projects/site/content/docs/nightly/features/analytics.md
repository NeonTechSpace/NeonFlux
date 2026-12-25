---
title: Statistics
searchTitle: Server statistics for Fluxer
description: See daily joins, daily leaves and hourly message counts per channel on a Fluxer server, without NeonFlux storing who wrote what
---

NeonFlux counts joins, leaves and messages, so staff see how active the server is and when. It keeps numbers only, never who did what. Counting starts off

## Set it up

### On the dashboard

1. Open **Run**, **Statistics**
2. Turn on the switch at the top. The first numbers show after about five minutes

### In chat

1. Send `!stats on`. Counting starts at once
2. Send `!stats` later for the last seven days

## Example

```text
Mod:   !stats
Bot:   (a summary of the last seven UTC days: joins, leaves, messages,
        the top three channels and the three busiest hours)
```

The busiest hours show in each reader's own timezone

## What the page shows

- **Is the server growing?** compares members, joins, leaves and messages a day of the last 7 days with the week before. Its charts show joins and leaves for 30 days and messages for 14
- A grid of the hours of the week shows when members write, for the last 7 or 30 days. **Only in this channel** narrows it to one channel
- **Where do they talk?** lists the ten busiest channels of the same days
- **All numbers as tables** holds the numbers behind the charts, also how many members finished the [newcomer checklist](./welcome.md#newcomer-checklist)

## What counts

- Joins, leaves and finished newcomer checklists, per day
- Messages per channel and hour. Commands count, and messages by bots, webhooks and the system do not
- A message in a thread or forum post counts under its parent channel

Days are UTC days. The hours of the week follow the time zone of whoever looks

## How it works

- New counts reach the dashboard about every five minutes. `!stats` sends what is waiting first, so it is always current
- Turning counting off keeps what was counted until it expires, and drops what was not sent yet
- A crash can lose the last few minutes

## Commands

The server owner, Administrators and members with Manage community can use these

| Command       | What it does                  |
| ------------- | ----------------------------- |
| `!stats`      | Shows the last seven UTC days |
| `!stats on`   | Starts counting               |
| `!stats off`  | Stops counting                |
| `!stats help` | Shows the syntax              |

## Limits

- Counts per channel and hour are kept for 35 days
- Counts of joins, leaves and finished checklists are kept for 400 days
- A channel can show under a thread's own name when NeonFlux could not read which channel the thread belongs to
