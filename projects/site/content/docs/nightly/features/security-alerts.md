---
title: Security alerts
searchTitle: Security alerts for Fluxer servers
description: Tells staff about new invites, bots, webhooks, risky permission changes and lookalike names, and can act on some of them
---

Security alerts tell staff when something happens that often comes before a raid or a takeover, such as an unknown bot that joins. Every alert starts off, and NeonFlux only reports unless it is told to act

## Set it up

### On the dashboard

1. Open **Protect**, **Logs**, pick a channel only staff can see under **One channel for everything** and select **Save** in the bar at the bottom. Alerts are posted there with the other [logs](./logs.md)
2. Open **Protect**, **Raid protection**, **Alerts** and select **Essential watch**. Every alert except the one for invites is on

### In chat

1. Send `!logs metadata route security #staff-alerts on`, with a channel only staff can read
2. Send `!logs metadata module on`. Alerts need these logs, and nothing else is logged unless it is routed too
3. Send `!alerts on all`

## Example

```text
Sam: !alerts expect bot 123456789012345678
Sam: !alerts action bots on

(A bot that is not on the list joins)
NeonFlux (in #staff-alerts): Unexpected bot joined
NeonFlux kicks the bot
```

## What each alert reports

| Alert           | Name on the dashboard, and what it reports                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bots`          | **An unknown bot joins**: A bot that joins and is not on the list of known bots                                                                                                    |
| `webhooks`      | **An unknown webhook appears or changes**: A webhook that is created or changed and is not on the list of known webhooks, with who did it                                          |
| `privileges`    | **Someone gains dangerous permissions**: A role that gains a dangerous permission, or a member given such a role, with who did it                                                  |
| `impersonation` | **Someone copies a staff name**: A member whose username, display name or nickname looks like that of the owner or staff                                                           |
| `invites`       | **Invites are made, deleted and used**: Each invite with its code, channel and creator, and which invite a new member used. Invites that never expire or have no limit are flagged |

The dangerous permissions are Administrator, Manage community, Manage roles, Manage channels, Manage webhooks, Ban members, Kick members and Time out members. Staff names are those of the owner and of members with Administrator, Manage community, Ban members, Kick members or Time out members

Invite logs show codes that let anyone join, so their channel has to stay with staff

## Known bots and webhooks

`!alerts expect bot <ID>` and `!alerts expect webhook <name>` keep an alert quiet about them, and `!alerts unexpect` undoes it. Several IDs or mentions work at once. On the dashboard, the lists are **Known bots** and **Known webhooks**, inside their alerts

## Let NeonFlux act

Three alerts can also act. Each action starts off, runs only while its alert is on, and needs the server owner or an Administrator to turn it on:

| Action                                                           | What NeonFlux does                                                                                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `!alerts action bots on`, **Kick it right away**                 | Kicks an unknown bot that joins. Needs Kick members and a role above the bot                                                                   |
| `!alerts action webhooks on`, **Delete new ones right away**     | Deletes a new unknown webhook. Needs Manage webhooks                                                                                           |
| `!alerts action privileges on`, **Take them back from the role** | Takes the gained permissions off the role again. Needs Manage roles and a role above that role. A member who was given a role is only reported |

What the owner, NeonFlux or a known bot did is never undone, and neither is a change without a known author. **Active defense** on the dashboard turns every alert and action on at once

NeonFlux tries each action once. When the result reads `uncertain`, Fluxer did not confirm it, and staff check the server by hand

## See and revoke invites

`!invites list` shows every invite with its code, channel, creator, uses and expiry. `!invites revoke <code>` deletes one, and members who joined with it stay. On the dashboard, **Show the invites** is further down on the same page

## How it works

- Names are compared after folding accents, case and lookalike letters, so `0` for `o` or a Cyrillic `а` still matches. Names of five characters or more also match with one letter changed, and names of ten or more with two. Names below three characters never match
- Each member and name raises one alert
- NeonFlux names the invite a new member used only when it is certain. During a burst of joins it leaves this out

## Commands

The server owner, Administrators and members with Manage community can use these. Anyone of them can turn an action off

| Command                                                                   | What it does                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `!alerts status`                                                          | Shows which alerts and actions are on, and how many bots and webhooks are known |
| `!alerts on\|off invites\|bots\|webhooks\|privileges\|impersonation\|all` | Turns alerts on or off                                                          |
| `!alerts expect\|unexpect bot <ID>...`                                    | Adds bots to the known ones, or takes them off                                  |
| `!alerts expect\|unexpect webhook <name>\|<ID>...`                        | Adds webhooks to the known ones, or takes them off                              |
| `!alerts expected [next]`                                                 | Lists the known bots and webhooks                                               |
| `!alerts action bots\|webhooks\|privileges on\|off`                       | Turns an alert's action on or off                                               |
| `!invites list [next]`                                                    | Lists the server's invites, newest first                                        |
| `!invites revoke <code>`                                                  | Deletes one invite                                                              |

## Limits

- Alerts and their actions do nothing while the logs are off
- The alerts for webhooks and permissions need View activity log. Invite lists, the invite a member used and staff names need Manage community. Reading a webhook by its name needs Manage webhooks
- Up to 8,192 bots and 8,192 webhooks can be known
- `!invites revoke` takes the code exactly as the list shows it, since codes differ by case
- An alert about a bot does not say who added it. `!logs metadata event audit-entry:28 #staff-alerts on` logs that
