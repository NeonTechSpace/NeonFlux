---
title: Anti-nuke
searchTitle: Set up anti-nuke on Fluxer
description: Spot one account destroying the server faster than a person works, and take away what it needs to go on
---

When a hacked account deletes channels, bans people or hands out dangerous roles in a burst, anti-nuke takes its dangerous roles away. It starts off, and at first it only records and alerts

## Set it up

### On the dashboard

1. Give NeonFlux **View activity log**, **Manage roles** and **Kick members** in the server's settings, and move its role above every staff role
2. Open **Protect**, **Raid protection**, **Anti-nuke** and turn on the switch at the top. Anti-nuke watches from then on
3. Choose **Act** next to **When one account goes wild** and select **Save** in the bar at the bottom, once what it caught looks right

### In chat

1. Give NeonFlux View activity log, Manage roles and Kick members in the server's settings, and move its role above every staff role
2. Send `!antinuke module on`. It watches from then on, and `!antinuke incidents` lists what it caught
3. Send `!antinuke mode enforce` once that looks right. Anti-nuke acts from then on

## Example

```text
Sam: !antinuke module on
NeonFlux: Anti-nuke is on, watch only

(A hacked helper deletes five channels in half a minute)
Sam: !antinuke incidents
NeonFlux: (lists incident #1: Channels deleted at machine speed. Watch only, nothing was done)

Sam: !antinuke mode enforce
NeonFlux: Anti-nuke now acts: strip. It cannot stop the owner or anyone ranked above NeonFlux
```

## Who it cannot stop

The server owner, anyone ranked at or above NeonFlux and trusted accounts only raise an alert. NeonFlux's own automation never counts. `!health safety` names the roles anti-nuke cannot reach once it is on

A person who destroys slowly is reported, not stopped, because ordinary cleaning up reaches the same pace

## Find out about an incident

Every incident goes to the staff log and the **Alerts and invite codes** topic of the [logs](./logs.md), so at least one of the two needs a channel. `!setup antinuke` says when both are missing. `!antinuke incidents` lists incidents in chat even without logs

On the dashboard, incidents are in **Protect**, **Moderation**, **Cases** under **Anti-nuke**, for the owner and the role that may read cases

## Give roles back

`!antinuke restore @member` gives back what the newest incident took and the member still lacks. The dashboard has **Give roles back** on the incident. A role that now ranks above NeonFlux stays out until NeonFlux is moved, and the reply names it. A [jailed](./jail.md) member has to be released first, since the jail takes roles away again

## Trust a bot or a person

A bot that clears many channels or members at once, or a voice bot that closes several rooms in a burst, can look like an attack. `!antinuke trust add @CleanupBot` makes anti-nuke only alert about it. On the dashboard, the list is **Trusted accounts**

## What it does to an account

| Response                                   | What happens                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `strip`, **Take away its dangerous roles** | Removes every role with a dangerous permission or a [bot-only right](./staff-rights.md) that NeonFlux outranks, and remembers which. The default |
| `kick`, **Kick it**                        | Kicks the account                                                                                                                                |
| `ban`, **Ban it**                          | Bans the account. NeonFlux needs Ban members                                                                                                     |

A bot without such a role is kicked instead of stripped. The account gets no DM

`!antinuke lockdown on` also lets anti-nuke start the [server-wide lockdown](./lockdown.md) when stopping one account is not enough: Two accounts fired within five minutes, or an account ranked at or above NeonFlux fired. It does that only while it acts, and `!lockdown off` lifts it

## How fast is too fast

Each limit counts what one account does. On the dashboard, **Standard** and **Strict** set all four at once

| Limit      | Standard                | Strict                  |
| ---------- | ----------------------- | ----------------------- |
| `bans`     | 10 in 30 seconds        | 5 in 30 seconds         |
| `kicks`    | 10 in 30 seconds        | 5 in 30 seconds         |
| `channels` | 5 deleted in 30 seconds | 3 deleted in 30 seconds |
| `roles`    | 5 deleted in 30 seconds | 3 deleted in 30 seconds |

These cannot be changed:

- 10 new webhooks or 15 unbans within 30 seconds
- 30 new channels and roles within 15 seconds
- Two prunes within five minutes
- Dangerous permissions added to 5 roles within 30 seconds, or roles with them given to or taken from 20 members
- Destruction of several kinds within 30 seconds that stays below each limit
- Accounts that reach a limit together, each with at least 60% of it in half its time

The numbers come from test cases, not from real servers, which is a reason to watch first

## How it works

- One incident acts once. Another by the same account within five minutes does nothing more
- When Fluxer refuses the kick, ban or role change, staff hear of it at once and the next thing the account does counts again. NeonFlux tries up to five times within five minutes
- When Fluxer does not confirm a kick, ban or role change, NeonFlux never repeats it. `!antinuke incident <number>` reads the member and settles it
- Bans, kicks and unbans a moderator makes through NeonFlux count against that moderator, and so does everything done through a bot-only right
- A slow attack alerts at most once per account each half hour. A bot that works faster than one action every 15 seconds is stopped even then

## Commands

The server owner and Administrators can use these. At DEFCON 1, turning anti-nuke down, reading incidents and giving roles back still work

| Command                                                          | What it does                               |
| ---------------------------------------------------------------- | ------------------------------------------ |
| `!antinuke status`                                               | Shows the settings                         |
| `!antinuke module on\|off`                                       | Turns it on or off                         |
| `!antinuke mode dry-run\|enforce`                                | Watches only, or acts                      |
| `!antinuke incidents [next]`, `!antinuke incident <number>`      | Lists what it found, or shows one          |
| `!antinuke restore @member`                                      | Gives roles back                           |
| `!antinuke trust add\|remove @member`                            | Chooses accounts it only alerts about      |
| `!antinuke trust list [next]`                                    | Lists the trusted accounts                 |
| `!antinuke response strip\|kick\|ban`                            | Chooses what it does to an account         |
| `!antinuke limit bans\|kicks\|channels\|roles <count> <seconds>` | Sets how much one account may do that fast |
| `!antinuke lockdown on\|off`                                     | Lets it start the lockdown. Off by default |

## Limits

- A limit is 2 to 100 actions in 5 to 3,600 seconds
- Counts stay in memory, so a restart forgets them
- A server keeps its newest 200 incidents, for up to 180 days once they are settled
- Tested against Fluxer: Real activity log entries firing the channels, roles, new channels and roles, dangerous permissions, webhooks, kicks, bans and unbans rules. On a real member, from simulated entries: Taking roles and giving exactly those back, and only alerting for the owner
- Not tested against Fluxer yet: Kicking or banning a real member, starting the lockdown from an incident, and a prune entry
