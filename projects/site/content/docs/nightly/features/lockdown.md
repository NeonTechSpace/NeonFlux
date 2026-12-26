---
title: Lockdown
searchTitle: Lock down a Fluxer server in a raid
description: Stop posting across a Fluxer server with one command during a raid, and give every channel its earlier permissions back afterwards
---

`!lockdown on` stops members from writing anywhere on the server, such as during a raid. `!lockdown off` gives every channel back exactly what the lockdown took. There is nothing to turn on first. NeonFlux needs Manage roles, and names it when it is missing

## Set it up

### On the dashboard

1. Open **Protect**, **Raid protection**, **Lockdown**
2. Open **Leaves out**, choose the channels that must stay open and select **Save** in the bar at the bottom
3. When trouble starts, select **Lock the server** and then **Start lockdown**
4. When it is over, select **Lift the lockdown** and then **Lift it now**

### In chat

1. Before any trouble, send `!lockdown exempt add #staff-chat` for each channel that must stay open
2. When trouble starts, send `!lockdown on`. The reply says how many channels are being locked
3. When it is over, send `!lockdown off`

## Example

```text
Sam: !lockdown on Raid in progress
NeonFlux: Lockdown on: 24 channels being locked, left alone: 5 only staff can see, 1 exempt. Check !lockdown status

Sam: !lockdown off Raid over
NeonFlux: Lockdown lifting: 24 channels being restored. Channels locked with !security lock stay locked. Check !lockdown status
```

## Which channels are locked

A lockdown covers text, announcement, forum, media, voice and stage channels, and the threads in them. Members can still join voice channels, and only the chat there is locked. These stay as they are:

- Channels on the exempt list
- Channels only staff can view. That means every role that sees the channel holds a staff permission: Administrator, Manage community, Manage roles, Manage channels, Manage messages, Ban members, Kick members or Time out members
- Channels where members already cannot write
- Channels created during the lockdown

A staff channel that a role without any of those permissions can see counts as public, and belongs on the exempt list before a raid

## Pause invites, DMs and stages too

A lockdown can do more, and each of these starts off:

| Setting                                                        | What it does                                                                                                           |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Pauses invites**, `!lockdown invites on`                     | Nobody can join with an invite. NeonFlux needs Manage community                                                        |
| **Pauses direct messages between members**, `!lockdown dms on` | Members cannot write to each other by DM through the server. NeonFlux needs Manage community                           |
| **Ends live stages for good**, `!lockdown stages on`           | Ends live stages and disconnects everyone in them. NeonFlux needs Manage channels, Mute members and Move members there |

Lifting the lockdown brings invites and DMs back when the lockdown paused them. An ended stage does not come back

Turning the pause of invites or DMs on or off takes effect at once when a lockdown is on. A pause or its end that Fluxer refuses gets up to five tries, and `!lockdown status` names what is left. `!lockdown on` or `!lockdown off` tries it again

## How it works

- The lockdown takes Send messages from the everyone role, and the permissions to write in and start threads where NeonFlux holds them itself. A role with its own permission to write in a channel can still write there, and the reply counts those channels
- It first allows NeonFlux to write in each channel, unless NeonFlux is an Administrator
- Lifting changes only what the lockdown changed. A change someone made meanwhile stays, and a channel that `!lock` already held stays locked
- The start and the end go to the staff log and the **Alerts and invite codes** topic of the [logs](./logs.md), when they have a channel

### When a channel fails

The work runs in the background, a few channels at a time, and goes on after a restart. A change that did not go through gets up to five tries. One that Fluxer did not confirm is never repeated by itself, and `!lockdown status` looks at those channels and settles them. Sending `!lockdown on` or `!lockdown off` again repeats the failed ones. On the dashboard, that is **Try the failed ones again** and **Check the unconfirmed ones**

While channels of the last lockdown are not back to normal, a new one is refused until `!lockdown off` restored them

### Lockdown, DEFCON or lock

- The lockdown stops members from writing in every public channel
- [DEFCON](./moderation.md#defcon) limits who can use NeonFlux and locks no channel
- `!lock` locks one channel

## Commands

The server owner, Administrators and the `security` [staff area](./moderation.md#who-may-do-what) with Manage roles can use these. At DEFCON 1, `!lockdown on`, `!lockdown off` and `!lockdown status` still work for the owner and Administrators

| Command                                 | What it does                                                    |
| --------------------------------------- | --------------------------------------------------------------- |
| `!lockdown on [reason]`                 | Starts it, or repeats the channels that failed                  |
| `!lockdown off [reason]`                | Lifts it, or repeats the channels that failed                   |
| `!lockdown status`                      | Shows its state and counts, and names up to 10 problem channels |
| `!lockdown exempt add\|remove #channel` | Leaves a channel out of the next lockdown, or takes it back in  |
| `!lockdown exempt list [next]`          | Lists the exempt channels                                       |
| `!lockdown invites on\|off`             | Pauses server invites during a lockdown                         |
| `!lockdown dms on\|off`                 | Pauses DMs between members during a lockdown                    |
| `!lockdown stages on\|off`              | Ends live stages when a lockdown starts                         |

## Limits

- Changing the exempt list does not change a lockdown that is already on
- Up to 500 channels can be exempt
- `!lock` is refused on a channel the lockdown holds
- Tested against Fluxer: Channels locked and restored to exactly what they had, also with the lift after a restart. Calculating from real permissions, posting went off for a real member, and stayed on where a role had its own allow
- Not tested against Fluxer yet: Fluxer really refusing a member's post, and NeonFlux's own allow
