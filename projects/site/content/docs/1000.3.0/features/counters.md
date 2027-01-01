---
title: Counters
searchTitle: Member counters in Fluxer channel names
description: Counter channels that rename an existing Fluxer channel or category with a live server member count or role member count, checked every ten minutes
---

A counter shows a number in the channel list, such as `Members: 120`. NeonFlux renames a channel that already exists to do that, and keeps the number right. It needs Manage channels, and a voice channel nobody can join works well. Counters start off

## Set it up

### On the dashboard

1. Open **Play**, **Counters and reminders**, **Counters** and turn on the switch at the top
2. Choose the **Channel to rename** and select **Create counter**. The channel shows the number of members

### In chat

1. Send `!counter add members #stats Members: {count}`. `{count}` becomes the number
2. Send `!counter module on`. The channel shows the number of members

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !counter add members #stats Members: {count}
Sam: !counter add role @Staff #team Staff: {count}
Sam: !counter module on

The channels are now called Members: 120 and Staff: 6
```

## Count a role

`!counter add role @Staff #team Staff: {count}` counts the members who have the role. On the dashboard, choose **Members with a role** under **Count**

NeonFlux needs one more permission to count roles: Manage roles, Manage community, Manage nicknames, Ban members, Kick members or Time out members. One of them is enough. If the server requires two-factor authentication for moderation, only Manage nicknames works

## How it works

- NeonFlux checks every 10 minutes and right after a change, and renames a channel only when the number is different
- When it cannot read a number, the channel keeps the name it has
- If the channel or the counted role is gone, or NeonFlux may not rename the channel, the counter turns off, and a note goes to the server. `!counter set` or **Save and turn on** brings it back
- Counters go on at every [DEFCON](./moderation.md) level, and their renames stay out of the [logs](./logs.md)
- Removing a counter leaves the channel with its last name

## Commands

| Command                                   | What it does                                       |
| ----------------------------------------- | -------------------------------------------------- |
| `!counter add members #channel <name>`    | Shows the number of members in the channel's name  |
| `!counter add role @role #channel <name>` | Shows how many members have a role                 |
| `!counter module on\|off`                 | Turns all counters on or off                       |
| `!counter set #channel <name>`            | Changes the name of a counter and turns it back on |
| `!counter remove #channel`                | Stops renaming a channel                           |
| `!counter list`                           | Lists the counters and any problem                 |

A name holds `{count}`, as in `Members: {count}`. Adding a counter to a channel that has one replaces it

## Limits

- Up to 5 counters, one per channel. Voice, text and announcement channels and categories work
- A name has up to 100 characters. The number is shown without separators, such as 1200
- There is no count of members who are online, and none of boosts
- The number of a role can be up to 30 seconds old
