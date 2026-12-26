---
title: Looking for group
searchTitle: Looking for group on Fluxer
description: Post activity and game groups on a Fluxer server that members join by reaction or command, opening a private voice room once the group fills up
---

A member posts what they want to play and how many people they need. Others join with one reaction, and once the group is full, NeonFlux opens a voice room only the group can see. Looking for group starts off

## Set it up

### On the dashboard

1. Open **Play**, **Events**, **Looking for group** and turn on the switch at the top
2. Choose the **Channel** for the groups
3. Choose the voice channel under **Full groups get a room from**. If there is none yet, **Set up voice rooms** leads to the page where one is made
4. Select **Save** in the bar at the bottom. Members can post groups with `!lfg`

### In chat

1. Send `!voice generator add Join to create`, unless the server already has [voice rooms](./voice.md)
2. Send `!lfg config generator #join-to-create`. Without it, a full group gets no room and cannot start
3. Send `!lfg config channel #looking-for-group`
4. Send `!lfg config on`. Members can post groups with `!lfg`

This needs the server owner, an Administrator or Manage community. Making the voice channel in chat also needs the rights that [voice rooms](./voice.md#set-it-up) name

## Example

```text
Rin: !lfg Deep Rock 4 in 30m bring mics
#looking-for-group: A card for group 1, Deep Rock, 1 of 4, with the reaction ✅

Sam reacts with ✅
Alex: !lfg join 1
Kai reacts with ✅

NeonFlux: @Rin @Sam @Alex @Kai Your group for Deep Rock is ready in Deep Rock
```

## Post and join groups

- `!lfg Deep Rock 4` looks for four people, counting the one who posts
- `in 30m`, `in 2h` or `in 1d` after the number says when it starts, up to 7 days ahead. Anything after that is a note
- A name with a number in it needs quotes, as in `!lfg "Portal 2" 2`
- ✅ on the card joins, and taking it away leaves. `!lfg join 1` and `!lfg leave 1` do the same
- Someone who reacts while NeonFlux is offline joins once it is back, if it has Manage messages. Taking ✅ away meanwhile does not leave, but `!lfg leave 1` does
- The member who posted the group cannot leave it, but can end it with `!lfg cancel 1`
- Posting and joining need read access to the channel and, where the server has a [rules panel](./verification.md), accepted rules
- When ✅ does not count, NeonFlux takes it back and says why under the card for 15 seconds
- A member who leaves the server gives their place back, and a group closes when its host leaves

## When a group starts

Without a start time, it starts by itself with the last free place. A full group with a start time waits for it: Its card says that it is full, and the room opens five minutes before the time. Its host can start any group earlier with `!lfg start 1`

NeonFlux makes a voice room with the name of the game, lets the group in, hides it from everyone else and mentions the members once

The room belongs to the host, who can use all [voice room commands](./voice.md), such as `!voice show` to open it to everyone. It waits for the first member until 10 minutes after the group started, or after the start time, and is deleted once it has been empty for 45 seconds. A host who already has a room keeps it, and the group is let in there

The voice channel chosen in the setup decides the category, the region and the size of the room. The room is never smaller than the group

When no room can open, the card says why. `!lfg start 1` tries again once that is fixed

A group that does not fill up closes after an hour, or an hour after its start time, and its card says so

## Commands

| Command                                     | Who            | What it does                                              |
| ------------------------------------------- | -------------- | --------------------------------------------------------- |
| `!lfg <activity> <size> [in <time>] [note]` | Members        | Posts a group                                             |
| `!lfg join <group>`, `!lfg leave <group>`   | Members        | Joins or leaves a group                                   |
| `!lfg list [next]`                          | Members        | Shows the open groups, 10 at a time                       |
| `!lfg start <group>`                        | Host, managers | Starts a group before it is full, or before its time      |
| `!lfg cancel <group>`                       | Host, managers | Ends a group                                              |
| `!lfg config`                               | Managers       | Shows the settings                                        |
| `!lfg config on\|off`                       | Managers       | Turns looking for group on or off                         |
| `!lfg config channel #channel\|none`        | Managers       | Sets where the cards go                                   |
| `!lfg config generator #generator\|none`    | Managers       | Sets the voice channel the rooms are modelled on          |
| `!lfg config expiry <10-1440>`              | Managers       | Sets how many minutes a group stays open, 60 by default   |
| `!lfg config size <2-25>`                   | Managers       | Sets the largest group, 10 by default                     |
| `!lfg config hosting <1-5>`                 | Managers       | Sets how many open groups a member can have, 1 by default |
| `!lfg config open <1-50>`                   | Managers       | Sets how many groups can be open at once, 20 by default   |

Managers are the server owner, Administrators and members with Manage community

## Limits

- NeonFlux needs View channel and Send messages in the channel, and Manage channels and Manage roles for the rooms. Add reactions puts ✅ on the card, and Manage messages removes a reaction that did not count
- The name of an activity has up to 50 characters and a note up to 200, each on one line
- Group rooms count toward the 50 [voice rooms](./voice.md) a server can have
- When the chosen voice channel is deleted, groups cannot start until another one is chosen
- While looking for group is off, nobody can post, join or start. Leaving and cancelling still work, and groups still close in time
- While [DEFCON](./moderation.md) is below 3, members cannot use it
