---
title: Moderation
searchTitle: Set up moderation on Fluxer
description: Issue warnings, timeouts, kicks and bans on Fluxer with numbered cases, DM notices, member appeals, DEFCON command limits and configurable retention
---

Staff warn, time out, kick and ban with short commands. Each action becomes a numbered case, and the member gets a DM with the reason. It starts off

## Set it up

### On the dashboard

1. Open **Protect**, **Moderation** and go to **Staff**
2. Turn on **!warn, !mute, !kick, !ban and more in chat**
3. Open **Who is staff**, choose the **Staff roles** and select **Save** in the bar at the bottom. Those roles can act from then on

**What a punished member reads** in the same place shows the direct message about a warning, timeout, kick or ban

### In chat

1. Send `!mod module on`. The server owner and Administrators can use `!warn`, `!mute`, `!kick` and `!ban` from then on
2. Send `!mod staff moderation @Moderators`, so that role can use them too
3. Send `!mod staff cases @Moderators`, so that role can look cases up

## Example

```text
Sam: !warn @Alex Posting invite links
NeonFlux: Case #12: Warning of @Alex succeeded. Member notified by DM

Sam: !mute @Alex 10m Spamming after a warning
NeonFlux: Case #13: Timeout of @Alex for 10 minutes succeeded. Member notified by DM

Sam replies to a message by Alex: !warn Posting the link again
NeonFlux: Case #14
Warning of @Alex succeeded
The case links the message you replied to
Member notified by DM

Sam: !case 14
```

The DM to Alex names the action, the server, the case number and the reason. While appeals are on, it also names the appeal commands

## Who may do what

Two things are needed: A staff role for the area, and the Fluxer permission for the action. The server owner and Administrators need no staff role

| Staff area   | Lets a role                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `moderation` | Warn, time out, kick, ban, delete messages, set slowmode and jail                                                         |
| `cases`      | Read cases, correct a reason and void a warning                                                                           |
| `automod`    | Create, change and delete [automod](./automod.md) rules                                                                   |
| `security`   | Lock channels, start the [lockdown](./lockdown.md), quarantine, and fill the [watchlist](./automod.md#when-someone-joins) |
| `appeals`    | Decide appeals                                                                                                            |

| Action                        | Fluxer permission |
| ----------------------------- | ----------------- |
| Warn, time out and quarantine | Time out members  |
| Kick                          | Kick members      |
| Ban                           | Ban members       |
| Delete messages               | Manage messages   |
| Slowmode                      | Manage channels   |
| Lock, lockdown and jail       | Manage roles      |

NeonFlux needs the same permission and a role above the member's highest role. It refuses to act on itself, the server owner, Administrators and members ranked at or above the sender. `!health` lists what NeonFlux is missing

`!mod staff moderation @Moderators @Helpers` replaces the roles of an area, so it names all of them, and `!mod staff moderation none` clears it. On the dashboard, **Different roles for each job** splits the areas. Staff can also act without any real permission, through [bot-only staff rights](./staff-rights.md)

## Short commands

`!ban` and `!mod ban` do the same, and that holds for every action

- **As a reply:** `!warn spam`, `!mute 1h spam`, `!kick` or `!ban 7d spam` in a reply acts on the author of that message, and the case links it
- **Reasons:** Everything after the member and the length is the reason. It needs no quotes and can be left out
- **Lengths:** `s`, `m`, `h`, `d` and `w`, combined without spaces, such as `90s` or `1h30m`. `!ban 7d @user spam` reads the same as `!ban @user 7d spam`
- **This channel:** `!lock`, `!unlock` and `!slowmode 10s` without a channel act on the channel they are sent in
- **Ban reasons that start with a number:** A ban or jail reason has to start with a letter, so that a mistyped length never becomes a permanent ban. `after 3 strikes` works, `3 strikes` does not
- **Another case:** `case <number>` before the reason links an earlier case, as in `!unban @user case 12 Appeal accepted`

While moderation is off, short commands do nothing, so another bot can answer them. An Administrator who sends one is told once an hour how to turn moderation on. A server's own [custom command](./custom-responses.md) named `ban` answers instead of the short form, and `!mod ban` keeps working

## Look up a case

`!cases @user` lists a member's cases and `!case 12` shows one. `!cases` in a reply lists the cases of that message's author

Cases answer in the channel only when nobody but staff can read it: Hidden from everyone, and shown only to roles with the `cases` staff area or Administrator. NeonFlux itself has to be let in as a member, not through a role. Anywhere else, the answer goes to the sender by DM

On the dashboard, cases are in **Protect**, **Moderation**, **Cases**. The page also finds a member by name and shows their history, corrects reasons, voids warnings and answers appeals. Only the server owner and one chosen role can open it. The owner chooses the role with `!mod private-role @role` or under **Case files** in **Rules**, and even Administrators need it. Every view is recorded in **Run**, **History**, **Changes**

## Staff log

`!logs channel #mod-log` posts every case to a channel, which only staff should be able to read. On the dashboard, **Choose** beside **Staff log** opens the same setting. [Logs](./logs.md) can post much more there

## Warning limit

The warning limit times a member out after repeated warnings. It is off by default

| Command                   | What it does                                                      |
| ------------------------- | ----------------------------------------------------------------- |
| `!mod warn-limit on`      | Turns it on, at first 3 warnings in 30 days with a 1 hour timeout |
| `!mod warn-limit 5 14 2h` | Sets 5 warnings in 14 days with a 2 hour timeout, and turns it on |
| `!mod warn-limit off`     | Turns it off                                                      |

It acts only while [automod](./automod.md) is set to act, even when automod itself is off. `!automod mode enforce` sets that. Until then it only opens a case that ends in `(watch only)`

- Warnings by automod count too. Voided warnings do not
- Only a new warning is checked, so turning it on acts on nobody at once
- Reaching the limit opens a case of its own, and the member starts again from zero
- The owner, Administrators and staff are never timed out by it, and a longer timeout that already runs stays. The case says why nothing happened

On the dashboard, the limit is the row that starts with **After 3 warnings** under **Staff**

## Appeals

Members can ask for a second look at a warning, timeout, kick, ban, quarantine or jail. `!appeal module on` turns appeals on, and on the dashboard it is **Members can appeal a punishment** under **Staff**

Members write in a DM with the bot, and banned members can too when Fluxer delivers the DM. In [multi mode](./first-steps.md#direct-messages), each command names the server, as in `!appeal --server 123456789012345678 cases`

| Command                                                   | Who      | What it does                                   |
| --------------------------------------------------------- | -------- | ---------------------------------------------- |
| `!appeal cases`                                           | Everyone | Lists the member's own cases                   |
| `!appeal submit 12 Please review this case`               | Everyone | Appeals case 12                                |
| `!appeal list`, `!appeal show 3`                          | Everyone | Lists the member's appeals or shows one        |
| `!appeal withdraw 3`                                      | Everyone | Withdraws an appeal                            |
| `!appeal review open`                                     | Staff    | Lists appeals still waiting, oldest first      |
| `!appeal review`, `!appeal review 3`                      | Staff    | Lists every appeal, newest first, or shows one |
| `!appeal approve 3 <reason>`, `!appeal reject 3 <reason>` | Staff    | Decides an appeal                              |
| `!appeal status`                                          | Staff    | Shows whether appeals are on and how many wait |
| `!appeal module on\|off`                                  | Admins   | Turns appeals on or off                        |

A new appeal is announced in the staff log, without its text. The member gets one DM with the decision and its reason

Approving an appeal does not undo the punishment. Staff undo it with the command the approval names

Nobody but the server owner can decide their own appeal, or void or reword a case about themselves

## DEFCON

DEFCON is an emergency level that limits who can use NeonFlux during trouble. It locks no channel, so members can still write. To stop that, use the [server-wide lockdown](./lockdown.md)

| Level | On the dashboard | What happens                                                                    |
| ----- | ---------------- | ------------------------------------------------------------------------------- |
| 3     | Normal           | Everything works                                                                |
| 2     | Staff only       | Only staff commands, appeals and [reports](./reports.md) work                   |
| 1     | Emergency        | Only the controls the owner and Administrators need to recover, and posts pause |

`!defcon set 2` changes it, and `!defcon status` shows it. On the dashboard, it is **Emergency level** at the top of **Protect**, **Moderation**. Changing it needs the owner or an Administrator. At level 1, `!lock`, `!lockdown on` and setting automod or the join checks to watch only still work for them, and staff who send a command the level stops are told so. Below level 3, what NeonFlux posts by itself waits, such as scheduled posts, stream alerts and reminders, and new members get no greeting

## How it works

- The DM for a kick or ban goes out right before the action, since a member who left may not be reachable. An action never waits more than 5 seconds for a DM, and the reply says whether the DM arrived
- A quarantine is a timeout for a suspected raider, and sends no DM. Bots get none either
- `!lock` stops the everyone role from writing in the channel and its threads. `!unlock` gives back exactly what the lock took, and leaves alone what someone changed in Fluxer since. A role with its own permission to write there still can
- A command acts on one member. `!kick @Alex @Sam` does nothing and asks for one command each, so nobody named second is missed
- If Fluxer does not confirm an action, NeonFlux never repeats it. `!mod recover <case>` checks what happened and marks the case as done or failed when Fluxer shows it
- A command that could not be read is explained only to staff

`!purge 20 @user` deletes at once, from the newest 500 messages of the channel it is sent in. `!purge 20` without a member only shows what would happen. Sending the same message again with `confirm` at the end, within 2 minutes, deletes the newest 20 messages of everyone

## Commands

| Command                                                    | What it does                                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `!warn @user [reason]`                                     | Warns a member                                                               |
| `!mute @user 10m [reason]`, `!timeout @user 10m [reason]`  | Times a member out, for up to one year                                       |
| `!unmute @user [reason]`, `!untimeout @user [reason]`      | Removes a timeout                                                            |
| `!kick @user [reason]`                                     | Kicks a member                                                               |
| `!ban @user [reason]`                                      | Bans a member until unbanned                                                 |
| `!ban @user 7d [reason]`, `!tempban @user 7d [reason]`     | Bans a member for a set time, from one minute to two years                   |
| `!unban <user-id> [reason]`                                | Lifts a ban                                                                  |
| `!purge 20 @user [reason]`                                 | Deletes up to 100 recent messages of one member                              |
| `!purge 20 [reason]`                                       | Asks first, then deletes recent messages of everyone                         |
| `!slowmode [#channel] 10s\|off [reason]`                   | Sets the time between messages, up to six hours                              |
| `!lock [#channel] [reason]`, `!unlock [#channel] [reason]` | Stops posting in one channel, or allows it again                             |
| `!jail @user [length] [reason]`, `!unjail @user [reason]`  | [Jails](./jail.md) a member, or releases them                                |
| `!security quarantine @user 10m [reason]`                  | Times out a suspected raider without a DM                                    |
| `!security release @user [reason]`                         | Ends a quarantine                                                            |
| `!cases [@user] [next]`, `!warnings [@user] [next]`        | Lists cases of every kind, newest first                                      |
| `!case <number>`                                           | Shows one case                                                               |
| `!mod history <case> [next]`                               | Shows a case's reason changes and voiding                                    |
| `!mod reason <case> <new reason>`                          | Corrects a case's reason                                                     |
| `!mod void <case>`                                         | Voids a warning. Nothing else can be voided                                  |
| `!mod recover <case>`                                      | Checks an action Fluxer did not confirm                                      |
| `!mod status`                                              | Shows the switch, the staff roles, the warning limit and how long cases stay |
| `!mod rights status`                                       | Shows [bot-only staff rights](./staff-rights.md)                             |
| `!defcon status`, `!defcon diagnose`                       | Shows the DEFCON level, or the level and which protections are on            |
| `!mod erase <case>`                                        | Erases a case's text and that of its appeals. The case stays                 |
| `!mod private-role @role\|none`                            | Chooses the role that may read cases on the dashboard                        |

Settings need the server owner or an Administrator in chat. On the dashboard, Manage community is enough for all but the staff roles and the DEFCON level

| Command                                                                   | Who    | What it does                                                |
| ------------------------------------------------------------------------- | ------ | ----------------------------------------------------------- |
| `!mod module on\|off`                                                     | Admins | Turns moderation on or off                                  |
| `!mod staff moderation\|cases\|automod\|security\|appeals @role...\|none` | Admins | Sets the staff roles of an area                             |
| `!mod warn-limit <2-20> <1-365> <length>`                                 | Admins | Sets warnings, days and the timeout, and turns the limit on |
| `!mod retention <1-3650>\|keep`                                           | Admins | Deletes cases after that many days, or keeps them           |
| `!logs channel #channel\|off`                                             | Admins | Chooses the staff log                                       |
| `!defcon set 1\|2\|3`                                                     | Admins | Changes the DEFCON level                                    |

## Limits

- A reason has up to 512 characters and an appeal up to 2,000
- Each case takes one open appeal per member and at most 20 appeals per member over time
- Cases and closed appeals are kept until erased, unless `!mod retention` sets a time
- `!purge` deletes 1 to 100 messages at a time
- A lock covers a whole channel. A thread follows its channel and cannot be locked alone
