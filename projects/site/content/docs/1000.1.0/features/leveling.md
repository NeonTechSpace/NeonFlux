---
title: Levels
searchTitle: Set up levels on Fluxer
description: Award Fluxer members XP for chat messages with cooldowns, rank cards, a server leaderboard and automatic reward roles stacked or replaced by level
---

Members earn points, called XP, by writing messages, and reach levels with them. A level can come with a role. Levels start off

## Set it up

### On the dashboard

1. Open **Play**, **Levels**
2. Turn on the switch at the top. It saves at once, and from now on every message can earn XP
3. To give a role at a level, select **Add a reward** under **Roles for reaching a level**, choose the level and the role, and select **Save** in the bar at the bottom

### In chat

1. Send `!level module on`. From now on, every message can earn XP
2. To give a role at a level, send `!level map 5 @Regular`

This needs the server owner or an Administrator

## Example

```text
Sam: !level module on
Sam: !level map 5 @Regular
Sam: !level announce here

Rin reaches level 5 and gets the role Regular
NeonFlux: @Rin reached level 5

Rin: !rank
NeonFlux: Level 5, 2,535 XP, rank #3, and how much is left to level 6
```

## How fast members level up

A message earns 15 XP, and the next one counts after 60 seconds. `!level rate 20 60` changes both. On the dashboard, **How fast levels come** has ready-made speeds and **Exact numbers**

Every level takes more than the one before. Level N starts at `100 × N × N` XP:

| Level | XP in total | Messages at 15 XP |
| ----- | ----------- | ----------------- |
| 1     | 100         | 7                 |
| 5     | 2,500       | 167               |
| 10    | 10,000      | 667               |
| 20    | 40,000      | 2,667             |

The highest level is 1000

These earn nothing: commands, messages without text, edits, direct messages, messages by bots, and the same text again within ten minutes

## Roles for a level

NeonFlux gives the role when the member reaches the level. It needs Manage roles, and its own role has to be above the ones it gives

- Members keep the roles of earlier levels. `!level rewards replace` leaves them only the highest one, and `!level rewards stack` goes back. Existing members are updated too
- NeonFlux takes away only roles it gave itself
- When the role of a level is deleted, that level gives nothing until it gets another role
- When a role moves above NeonFlux's own, move it back below. Members who waited get it within an hour
- A member who still has to accept the [rules](./verification.md), or is in jail, gets the role soon after that is over
- Turning levels off leaves the roles in place
- A member who leaves and comes back keeps the XP. The role returns with the next message, or with `!level reconcile @member`

On the dashboard, **Add many at once** takes a list with one level and role a line

## XP in calls

`!level voice 10` gives 10 XP for every 5 minutes in a call. This starts off. On the dashboard, that is **Time in calls earns XP too**

- Time counts only while at least two people in the call are not muted, not deafened, not bots and not in the AFK channel
- A member can earn four hours' worth a day. `!level voice 10 300` sets another maximum, here 300 XP. The day changes at midnight UTC

## Tell everyone about a new level

`!level announce here` posts a line where the member wrote, and `!level announce #levels` in one channel. With `rewards` at the end, as in `!level announce here rewards`, only levels with a role are announced. The line notifies nobody. This starts off

A level reached in a call is announced only when a channel is chosen

## Choose where XP counts

- `!level only channels #general #off-topic` lets only these channels and their threads earn XP. `none` in place of the channels removes the limit
- `!level exclude channels #spam` and `!level exclude roles @Muted` leave channels or roles out. Each command replaces the whole list

Left-out channels and roles earn nothing in calls either, while the first list is only about messages. Categories cannot be in a list. On the dashboard, all three are under **Where it counts**

## Change or reset XP

- `!level correct @Rin 5000 Moved from the old server` sets a member's XP
- `!level reset member @Rin Test account` shows what will happen and the command that confirms it
- `!level reset server New season` does the same for everyone. All scores start at zero

On the dashboard, these are **Change someone's XP** and **Set everyone's XP back to zero**. They need the owner or an Administrator there too, while Manage community is enough for the rest

## Commands

Members use the first two. The others need the owner or an Administrator

| Command                                               | What it does                                            |
| ----------------------------------------------------- | ------------------------------------------------------- |
| `!rank [@member]`                                     | Shows XP, level and rank                                |
| `!leaderboard [next]`                                 | Shows the members with the most XP, 10 at a time        |
| `!level module on\|off`                               | Turns levels on or off                                  |
| `!level map <1-1000> @role`                           | Gives a role at a level                                 |
| `!level unmap <level>`                                | Stops giving the role of a level                        |
| `!level rewards stack\|replace`                       | Keeps all earned roles, or only the highest             |
| `!level rate <1-100 XP> <15-3600 seconds>`            | Sets the XP of a message and the wait after it          |
| `!level voice <1-100 XP>\|off [1-10000 XP a day]`     | Sets the XP for 5 minutes in a call                     |
| `!level announce off\|here\|#channel [rewards]`       | Sets where new levels are announced                     |
| `!level only channels <#channels...\|none>`           | Lets only these channels earn XP                        |
| `!level exclude channels\|roles <list...\|none>`      | Sets the channels or roles without XP                   |
| `!level config`                                       | Shows the settings                                      |
| `!level config only\|channels\|roles\|rewards [next]` | Shows one list in full                                  |
| `!level clear [confirm]`                              | Removes all roles for levels. Asks first                |
| `!level correct @member <0-100000000> <reason>`       | Sets a member's XP                                      |
| `!level reset member @member <reason> [confirm]`      | Resets one member. Asks first                           |
| `!level reset server <reason> [confirm]`              | Resets everyone. Asks first                             |
| `!level status`                                       | Shows roles that still have to be given or could not be |
| `!level reconcile [@member]`                          | Checks the roles of everyone or one member again        |
| `!level audit [next]`                                 | Shows the last corrections and resets                   |

## Limits

- Members with the same XP share a rank, so ranks can run 1, 2, 2, 4. Without XP there is no rank
- Members who left are not in the leaderboard or the ranks. They are back with their XP when they return
- Up to 500 channels in each list, 250 roles without XP and 250 roles for levels. A long list is easier on the dashboard
- While [DEFCON](./moderation.md) is below 3, calls earn nothing and roles for new levels wait
- After a restart, messages and minutes that were not counted yet are lost
- A bot that reaches its [usage limit](../self-hosting/optional-services.md#bill-guard-budget) gives no XP for a while
- Corrections and resets are listed for 180 days
- NeonFlux stores no texts, names or pictures for levels
