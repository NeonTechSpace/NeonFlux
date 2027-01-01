---
title: Reminders
searchTitle: Set reminders on Fluxer
description: Set personal timed reminders from one minute to one year that NeonFlux delivers privately by direct message, with commands to list or cancel them
---

Members ask NeonFlux to remind them of something, and get a DM when the time comes. Staff never see what a reminder says. Reminders start off

## Set it up

### On the dashboard

1. Open **Play**, **Counters and reminders**, **Reminders**
2. Turn on the switch at the top. It saves at once, and members can use `!remind`

### In chat

1. Send `!remind module on`. Members can use `!remind`

This needs the server owner, an Administrator or Manage community

## Example

```text
Rin: !remind 2h take out the bins
NeonFlux: Reminder #1 set. NeonFlux will DM you

(two hours later)
NeonFlux (DM): Reminder from Pixel Camp: take out the bins
```

## Set, list and cancel

- `!remind 30m check the oven` counts from now. A time is written like `30m`, `12h`, `7d` or `1d12h`, from a minute to 365 days
- `!remind list` sends the member their own list by DM
- `!remind cancel 1` cancels reminder 1. Every member's numbers start at 1

The commands work in the server, not in a DM

## When a DM is not possible

A member who does not accept DMs gets the reminder in the channel where they set it, with a mention that notifies nobody. That happens only while NeonFlux can write there and the [automod](./automod.md) word rules allow the text. Otherwise the reminder stays in `!remind list` as not delivered

## How it works

- A reminder arrives a few seconds after its time. If NeonFlux was offline then, it follows as soon as NeonFlux is back
- NeonFlux never sends one twice. When it cannot tell whether a reminder arrived, the list says so
- A member who left the server gets none, and the reminder is deleted
- While reminders are off or [DEFCON](./moderation.md) is below 3, they wait. While they are off, members can still list and cancel theirs

## Commands

| Command                   | Who      | What it does                                                  |
| ------------------------- | -------- | ------------------------------------------------------------- |
| `!remind <time> <text>`   | Everyone | Sets a reminder                                               |
| `!remind list [next]`     | Everyone | Sends the member's reminders of this server by DM             |
| `!remind cancel <number>` | Everyone | Cancels one                                                   |
| `!remind settings`        | Everyone | Shows whether reminders are on and how many a member can keep |
| `!remind module on\|off`  | Managers | Turns reminders on or off                                     |
| `!remind limit <1-25>`    | Managers | Sets how many reminders each member can keep, 25 by default   |

## Limits

- A text has up to 500 characters
- Up to 25 reminders per member and 5,000 per server. Those that could not be delivered count too
- Delivered and cancelled reminders are deleted at once, all others 30 days after their time
- Members can delete theirs with [`!mydata`](./your-data.md)
