---
title: Bot-only staff rights
searchTitle: Moderators without Fluxer permissions
description: Grant staff roles bot-only moderation rights without native Fluxer permissions, enforcing per-member and server rate limits with full case logging
---

Staff can ban, time out or lock channels through NeonFlux without holding the Fluxer permission for it. A hacked staff account can then do only what the limits allow, and every action has a case. It starts off, and only the server owner can turn it on

## Set it up

### On the dashboard

1. Open **Protect**, **Moderation**, **Staff rights** and turn on the switch at the top
2. Choose the **Staff role**, tick what it may do and select **Grant rights**
3. Open the **Rules** tab. Under **Staff**, turn on the first switch, and add the role to **Who is staff**
4. Take the real permissions away from that role in Fluxer, and keep it below NeonFlux's role

### In chat

1. Send `!mod rights on`
2. Send `!mod rights grant @Helpers timeout purge`
3. Send `!mod module on` and `!mod staff moderation @Helpers`, if that is not done yet. The second one replaces the roles set there before, so name every role
4. Take the real permissions away from that role in Fluxer, and keep it below NeonFlux's role

## Example

```text
Owner: !mod rights on
Owner: !mod rights grant @Helpers timeout purge jail

Alex, a helper: !mute @Jo 10m Spam
NeonFlux: Case #31: Timeout of @Jo for 10 minutes succeeded. Member notified by DM
```

## The rights and their limits

A right covers an action and undoing it. Each member can use it only so often, and all members together three times as often. For `ban`, that is 3 times in 10 minutes for one member and 9 for all:

| Right        | Covers                          | One member, in 10 minutes |
| ------------ | ------------------------------- | ------------------------- |
| `ban`        | Ban and unban                   | 3                         |
| `kick`       | Kick                            | 5                         |
| `timeout`    | Timeout and removing it         | 10                        |
| `purge`      | Deleting messages in bulk       | 5                         |
| `slowmode`   | Slowmode                        | 10                        |
| `lock`       | Locking and unlocking a channel | 5                         |
| `quarantine` | Quarantine and release          | 5                         |
| `jail`       | [Jail](./jail.md) and unjail    | 3                         |

`!mod rights limit timeout 5 10` allows 5 timeouts in 10 minutes. On the dashboard, that is **Limits for each person**. `!health safety` warns about limits above these

Warnings, the server-wide lockdown and deleting a single message have no right and keep needing the real permission

## When someone goes over the limit

The action is refused, all rights of that member are suspended and the security topic of the [logs](./logs.md) gets a record. `!mod rights status` names who is suspended, and the owner lifts it with `!mod rights clear @member` or under **Suspended staff** on the dashboard. When all members together reach their limit, the action is refused and recorded, and nobody is suspended

[Anti-nuke](./anti-nuke.md) counts every action through a right. When it fires on a member, their rights are suspended too, also while it only watches

## How it works

- A right adds to a [staff area](./moderation.md#who-may-do-what) and does not replace it: `lock` and `quarantine` need `security`, the others `moderation`
- [DEFCON](./moderation.md#defcon) still applies, the target must rank below the member and NeonFlux, and NeonFlux still needs its own permission
- A role counts only while it ranks below NeonFlux
- Fluxer's activity log and the staff log name the member who acted
- An action Fluxer did not confirm counts once and is never repeated. `!mod recover` needs the real permission, so someone else checks it

## Commands

| Command                                       | Who                    | What it does                                                   |
| --------------------------------------------- | ---------------------- | -------------------------------------------------------------- |
| `!mod rights on`                              | Owner                  | Turns it on                                                    |
| `!mod rights off`                             | Owner or Administrator | Turns it off, also at DEFCON 1                                 |
| `!mod rights grant @role <right>...`          | Owner                  | Gives a role rights                                            |
| `!mod rights revoke @role [right...]`         | Owner or Administrator | Takes rights from a role, also at DEFCON 1                     |
| `!mod rights status`                          | Staff                  | Shows who holds what and who is suspended                      |
| `!mod rights clear @member`                   | Owner                  | Lifts a suspension and starts the count again                  |
| `!mod rights limit <right> <count> <minutes>` | Owner                  | Changes a member's limit, 1 to 50 actions in 1 to 1440 minutes |

## Limits

- It cannot limit a hacked owner, who can turn it off, or a hacked Administrator, who has every real permission
- It cannot limit a member who still holds the real permission and acts in Fluxer directly
- It cannot stop a hacked staff account within its limits. Three bans still happen before the fourth is refused
- NeonFlux's own token becomes the more valuable target, since it holds the permissions these roles no longer need
- A timeout and a quarantine undo the same way, so `timeout` can lift a quarantine and `quarantine` can lift a timeout
- A purge names no target, so `purge` can delete anyone's messages, including the owner's. It counts as one action however many messages it deletes
- A member who is timed out holds no right until the timeout ends, and a channel action needs a member who can view the channel
- Up to 50 roles can hold rights
- Rights stay out of backups, so the owner grants them again by hand after a restore. They are in the readable export
- Tested on a real member with no real permission: Slowmode, lock, unlock and purge through rights, refusals, the limit, suspension and clearing it, and the link to anti-nuke. A test script sent the commands
- Not tested against Fluxer yet: A right acting on another member, and a person typing the commands
