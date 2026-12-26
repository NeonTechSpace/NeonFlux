---
title: Birthdays and anniversaries
navTitle: Birthdays
searchTitle: Birthday wishes and anniversaries on Fluxer
description: Let Fluxer server members opt in by DM for public birthday or join anniversary posts in a celebrations channel on a chosen schedule and time zone
---

NeonFlux congratulates members in a channel on their birthday, or on the day they joined the server. Only those who sign up are celebrated, and nobody else can sign them up. Both start off

## Set it up

### On the dashboard

1. Open **Play**, **Profiles**, **Birthdays and anniversaries** and turn on the switch at the top
2. Open **Birthdays**, choose the **Channel** and the time, and change the text if it should say something else
3. Select **Start posting birthdays**
4. Select **Copy this for members** and post the copied line where members read it

**Join anniversaries** on the same page work the same way

### In chat

1. Send `!publish template create birthday`, then `!publish template set birthday content "Happy birthday {user.mention}"`
2. Send `!milestone configure birthday #celebrations Europe/Berlin 09:00 earlier template birthday`, with the time and time zone of the post
3. Send `!milestone enable birthday`, then `!milestone module on`
4. Tell members to send `!milestone birthday set 03-14 confirm #celebrations` to NeonFlux in a DM, with their own month and day

The first three steps need the server owner or an Administrator. For anniversaries, `anniversary` takes the place of `birthday`

## Example

```text
Jo (DM): !milestone birthday set 03-14 confirm #celebrations
Jo (DM): !milestone anniversary on confirm #celebrations

(on March 14 at 9:00)
#celebrations: Birthday celebration
Happy birthday @Jo
```

## Sign up or leave

Members do this in a DM with NeonFlux, so the date stays between the two. The channel in the command is the one their post will appear in, which has to match the one staff chose

- `!milestone birthday set 03-14 confirm #celebrations` signs up for a birthday, written as month and day. NeonFlux asks for no year
- `!milestone anniversary on confirm #celebrations` signs up for the day they joined. NeonFlux takes the date from Fluxer
- `!milestone me` shows what a member signed up for
- `!milestone remove` ends it and deletes the date

Staff cannot see anyone's date. A post shows neither the date nor an age. A member can choose to show the day and month on their [profile](./profiles.md)

When staff move the posts to another channel, everyone has to sign up again, because they agreed to the old one. The reply to `!milestone configure` says how many that are, with a line to post for them. Leaving the server ends a sign-up too

## Words for the message

| Placeholder      | Fills in                                            |
| ---------------- | --------------------------------------------------- |
| `{user.mention}` | The member as a mention, which notifies them        |
| `{user}`         | The member's name                                   |
| `{server}`       | The server's name                                   |
| `{years}`        | The years since they joined, only for anniversaries |

An edit of the saved message reaches the next post. If the message is deleted, or no longer fits, NeonFlux sends the last copy that did

`!milestone preview birthday` shows the post to the one who asks, in a DM

## How it works

- Someone born on February 29 is celebrated on February 28 in other years
- Anniversaries start with the first full year
- A post that is late still goes out that day, until midnight in the chosen time zone
- Signing up after the time of the post starts with the next year
- When clocks change and the time comes twice, `earlier` or `later` in the setup chooses one, and `reject` skips the post. A time that does not exist is skipped
- NeonFlux puts a line above the message, `Birthday celebration` or `Membership anniversary (2 completed years)`
- A post notifies only the member it is about, and only with `{user.mention}`

## Commands

For members, in a DM:

| Command                                          | What it does                          |
| ------------------------------------------------ | ------------------------------------- |
| `!milestone birthday set MM-DD confirm #channel` | Signs up for a birthday post          |
| `!milestone anniversary on confirm #channel`     | Signs up for an anniversary post      |
| `!milestone me`                                  | Shows what the member signed up for   |
| `!milestone remove [birthday\|anniversary]`      | Ends one or both and deletes the date |

For the owner and Administrators:

| Command                                                                                                     | What it does                                    |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `!milestone configure birthday\|anniversary #channel <zone> <HH:mm> earlier\|later\|reject template <name>` | Sets where, when and with which message         |
| `!milestone enable\|disable birthday\|anniversary`                                                          | Turns one of them on or off                     |
| `!milestone clear birthday\|anniversary`                                                                    | Removes the settings of one                     |
| `!milestone module on\|off`                                                                                 | Turns both on or off for the server             |
| `!milestone preview birthday\|anniversary`                                                                  | Shows the post privately                        |
| `!milestone status [birthday\|anniversary [next]]`                                                          | Shows the settings, or the recent posts of one  |
| `!milestone reconcile birthday\|anniversary <post-number>`                                                  | Checks a post that was not confirmed            |
| `!milestone forget birthday\|anniversary <post-number> [confirm]`                                           | Stops following a finished post. The post stays |

On the dashboard, Manage community is enough. In [multi mode](./first-steps.md#direct-messages), a DM command needs the server ID, as in `!milestone --server 123456789012345678 me`

## Limits

- Up to 1,000 members can sign up on a server
- NeonFlux needs View channel, Send messages and Read message history in the channel, and Embed links when the message has an embed
- While [DEFCON](./moderation.md) is below 3, a post waits and goes out if the level is back at 3 that same day
- A sign-up sent in a server channel by mistake is not stored, but others can read that message until it is deleted
- Posts that were sent stay after a member ends their sign-up
