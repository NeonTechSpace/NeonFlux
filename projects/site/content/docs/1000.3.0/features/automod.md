---
title: Automod
searchTitle: Set up automod on Fluxer
description: Rules that catch spam, mention floods, bad links and blocked words, and that can watch first without touching anyone
---

Automod reads every message and deletes it, warns the author or times them out when a rule catches it. It starts off, and it can first only write down what it would do

## Set it up

### On the dashboard

1. Open **Protect**, **Moderation** and go to **Spam and link filters**
2. Choose what to stop, such as **Too many messages**, and select **Add filter**. The filter is in the list
3. Choose **Act** next to **Spam and link filters** and select **Save** in the bar at the bottom. The filter works from then on

**Watch only** in place of **Act** writes catches down and touches nobody

Below **What happens** is a channel to try a filter in before it is saved. A message written there shows at once whether the filter stops it and what the member would read about it. Nothing of it is sent or kept

### In chat

1. Send `!automod create spam spam delete`. This rule deletes messages from the fifth one within 10 seconds on
2. Send `!automod module on`. Automod only writes catches down at first, and `!mod list` shows them
3. Send `!automod mode enforce` when it catches the right messages. It acts from then on

## Example

```text
Sam: !automod create prohibited words warn "free nitro"
NeonFlux: Automod rule prohibited created
Sam: !automod module on

Jo writes: Get your free nitro here
Sam: !mod list
NeonFlux: (lists case #15 about @Jo, opened by Automod)

Sam: !automod mode enforce
```

From then on, whoever writes `free nitro` gets a warning, with a case and a DM

## What a rule can catch

A rule has a name, a type and an action. The dashboard calls rules filters

| Type              | Name on the dashboard, and what it catches                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `spam`            | **Too many messages**: Many messages by one member, 8 in 10 seconds by default                                            |
| `repeat`          | **Repeated messages**: The same text, files or stickers again, 3 in 30 seconds by default                                 |
| `channel-burst`   | **Many channels at once**: One member writing in many channels, 4 in 15 seconds by default                                |
| `raid-wave`       | **Many accounts, one message**: The same text or file from several accounts. By default 4 accounts in 20 seconds          |
| `mentions`        | **Mentions in one message**: 5 mentions in one message by default. `@everyone` and `@here` are always caught              |
| `mention-rate`    | **Mentions over time**: Mentions added up across messages, 10 in 30 seconds by default                                    |
| `link-rate`       | **Links over time**: Links added up across messages, 6 in 30 seconds by default                                           |
| `deceptive-links` | **Fake links**: Links whose text names another address, and sites that imitate well-known ones                            |
| `invites`         | **Server invites**: Invites to other servers, by a listed piece of an invite link                                         |
| `domains`         | **Websites**: Links to listed sites, or to every site not listed                                                          |
| `words`           | **Words**: Listed words or phrases, also when invisible characters hide in them                                           |
| `attachments`     | **Files**: Dangerous files such as `exe`, `bat`, `apk` or `iso`, plus listed file types. Or every type that is not listed |

The actions are `log`, which only writes a case, `delete`, `warn` and `timeout`. A timeout lasts 10 minutes unless `!automod update <name> duration 1h` changes it. It deletes the message too, while `warn` leaves the message in place

A rule that counts acts from the message that reaches its number, and what came before stays. With `raid-wave` at its default, the first three accounts keep their messages

A member whose message is deleted gets a DM that says why, such as `Too many links in a short time`, at most once in 10 minutes. The same message from many accounts and trap channels send none, since spam bots are behind those

`words`, `domains` and `invites` need a list. The dashboard starts an invite filter with the usual invite links, and in chat they are written out, as in `!automod create no-invites invites delete "fluxer.gg/" "discord.gg/"`

## Lists of words and sites

- An entry is plain text. Upper and lower case count as the same
- In `words` rules, an entry matches whole words, so `bad` catches `that is bad!` but not `badge`
- A `*` at the start or end lifts that edge, so `cat*` also catches `cats` and `*cat` catches `bobcat`
- Words in scripts written without spaces, such as Chinese, Japanese and Thai, match inside text
- A link counts the same in bold, struck through, as a spoiler or in quotes
- In `domains` rules, a site includes its subdomains. On the dashboard, a pasted link becomes the name of its site. `!automod update <name> domain-mode allow` turns the list around, so every other site is caught. For `attachments`, the same setting lets only the listed file types through
- In `deceptive-links` rules, the list holds the server's own sites to protect from copies. They always pass
- In `invites` rules, invites to the server itself always pass, so its own link needs no exception. NeonFlux asks Fluxer where a Fluxer invite leads. A message with more than three different invites gets no such check
- NeonFlux never opens a link

`!automod update <name> patterns add "first" "second"` makes a list longer. A long list is easier on the dashboard, where many lines can be pasted at once

## Leave out channels and roles

`!automod update spam exempt-channels #bots` skips a channel, and `!automod update spam exempt-roles @Trusted` skips a role. `!automod update spam channels #general` limits the rule to that channel. Each command replaces the list it changes, and `all` clears it. On the dashboard, all three are under **More options** in the filter

The server owner, Administrators and every [staff role](./moderation.md#who-may-do-what) are always skipped

A **Files** filter also has **Try it** under **More options**, which shows what would happen to a file by channel and role

## When someone joins

These checks watch new members and trap channels. They sit under **When someone joins** in **Protect**, **Moderation**, with their own choice of **Off**, **Watch only** and **Act**, and a switch for each check. In chat, `!security module on` and `!security mode enforce` do that, and each check has its own `module on`

| Check                                                 | What it does                                                                                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Many people at once**, `!security joins`            | Opens a case when 10 people join within 10 seconds. Once the checks act, it can also pause invites and raise [DEFCON](./moderation.md#defcon) to 2       |
| **Suspicious accounts**, `!security alt`              | Looks for signs of a fake account, and writes them down, times the member out or [jails](./jail.md) them                                                 |
| **Limits right after joining**, `!security probation` | Stops links, invites to other servers, files and forwarded messages in the first 30 minutes. The message is deleted, and the author can be timed out too |
| **Trap channels for spam bots**, `!security honeypot` | Deletes what is written in a chosen channel and times its author out for 15 minutes                                                                      |
| **Watchlist**, `!security watchlist`                  | Opens a case when a listed user joins. An entry lasts a year                                                                                             |

For example, `!security honeypot add #do-not-write`, `!security honeypot module on`, `!security module on` and `!security mode enforce` set a trap

- The signs of a fake account are an account younger than 24 hours, Fluxer's own spammer mark, a name like a member banned or jailed in the last 7 days, and hidden letters or bait in the name. A missing profile picture can count too. Bots are not checked
- Invites that the check paused stay paused until someone turns them on again in Fluxer, and DEFCON stays at 2 until someone sets it back. The case says which of the two happened. Pausing needs Manage community for NeonFlux
- NeonFlux keeps the names of banned and jailed members only while it runs, so a restart or an update forgets them. A member who was unbanned or released no longer counts
- A watchlist case names the command that shows why the member is listed, since only the `security` staff may read the reason
- A timeout or jail by the check for suspicious accounts lasts one hour, unless `!security alt duration <length>` changes it, from a minute to a week. Someone already jailed who comes back stays jailed as before
- Staff are never caught, and up to 20 roles can be left out of the limits right after joining

## How it works

- A message gets at most one automatic action, also when several rules and join checks match. Rules that act go before rules that only log. Among those, the highest priority goes first, then the name in alphabetical order
- A catch opens a [case](./moderation.md). While automod is on watch only, its reason ends in `(watch only)`
- What the same rule catches from the same member within its window joins that case, which counts the messages. A burst is one case and one post in the staff log that way, and every message is still deleted. A warning always is a case of its own
- When NeonFlux lacks the permission or ranks below the author, it opens a case that says so and does nothing else. When it may not time the author out, it still deletes the message where it can
- Messages a member sent right before a timeout took hold are deleted too, and the member gets one DM
- Edited messages are checked again for words, links, files and mentions, and do not count toward an amount over time. A message that a rule only logged can still be deleted after an edit
- Forwarded messages are read like the message itself, and a rule for a channel covers its threads
- Warnings by automod count toward the [warning limit](./moderation.md#warning-limit)

Messages by webhooks and other bots are skipped until `!automod bots on`, or **Check bots and webhooks too** on the dashboard. They have no member to warn or time out, so `warn` only writes a case and `timeout` deletes the message

The [presets](./first-steps.md) `relaxed`, `balanced` and `strict` set up rules, join checks and the warning limit in one go

## Commands

| Command                                                                                     | Who    | What it does                                 |
| ------------------------------------------------------------------------------------------- | ------ | -------------------------------------------- |
| `!automod create <name> <type> <action> ["entry"...]`                                       | Staff  | Adds a rule, which is on at once             |
| `!automod list [next]`, `!automod show <name>`                                              | Staff  | Lists rules or shows one                     |
| `!automod enable\|disable\|delete <name>`                                                   | Staff  | Turns a rule on or off, or deletes it        |
| `!automod update <name> action\|threshold\|window\|duration\|priority\|domain-mode <value>` | Staff  | Changes a setting. `window` is in seconds    |
| `!automod update <name> patterns "first" "second"`                                          | Staff  | Replaces the list. `none` clears it          |
| `!automod update <name> patterns add\|remove "first"`                                       | Staff  | Adds or removes some entries                 |
| `!automod update <name> channels\|exempt-channels\|exempt-roles <mentions or IDs>...\|all`  | Staff  | Sets where the rule applies and who it skips |
| `!automod status`                                                                           | Staff  | Shows whether automod is on and its mode     |
| `!automod module on\|off`                                                                   | Admins | Turns automod on or off                      |
| `!automod mode dry-run\|enforce`                                                            | Admins | Watches only, or acts                        |
| `!automod bots on\|off`                                                                     | Admins | Checks webhook and bot messages too          |

Staff here means the `automod` staff area. The checks for new members have their own commands, where staff means the `security` area:

| Command                                                                           | Who    | What it does                                                       |
| --------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------ |
| `!security status`                                                                | Staff  | Shows every setting below                                          |
| `!security module on\|off`, `!security mode dry-run\|enforce`                     | Admins | Turns the checks on or off, and lets them act                      |
| `!security joins module on\|off`                                                  | Admins | Watches for many joins at once                                     |
| `!security joins threshold <2-100>`, `!security joins window <1-300>`             | Admins | Sets how many joins in how many seconds                            |
| `!security joins raid-mode off\|defcon2`, `!security joins pause-invites on\|off` | Admins | Raises DEFCON to 2, or pauses invites                              |
| `!security alt module on\|off`                                                    | Admins | Looks for signs of a fake account                                  |
| `!security alt age <0-8760>`                                                      | Admins | Sets the youngest account age in hours. 0 accepts any age          |
| `!security alt avatar\|spammer\|evaders\|names on\|off`                           | Admins | Chooses the signs that count                                       |
| `!security alt action log\|quarantine\|jail`, `!security alt duration <length>`   | Admins | Chooses what happens, and how long a timeout or jail lasts         |
| `!security probation module on\|off`, `!security probation window <1-10080>`      | Admins | Limits new members, for that many minutes                          |
| `!security probation links\|invites\|attachments\|forwards on\|off`               | Admins | Chooses what is stopped                                            |
| `!security probation action log\|delete\|timeout`                                 | Admins | Chooses what happens                                               |
| `!security probation duration <length>`                                           | Admins | Sets how long the timeout lasts, from a minute to a day            |
| `!security probation exempt-roles @role...\|none`                                 | Admins | Leaves roles out                                                   |
| `!security honeypot module on\|off`, `!security honeypot add\|remove #channel`    | Admins | Turns trap channels on or off, or changes them                     |
| `!security honeypot list`                                                         | Staff  | Lists the trap channels                                            |
| `!security watchlist module on\|off`                                              | Admins | Turns the watchlist on or off                                      |
| `!security watchlist add\|update @user <reason>`                                  | Staff  | Adds someone, by ID too, or changes the reason                     |
| `!security watchlist show\|remove @user`, `!security watchlist list [next]`       | Staff  | Shows or removes an entry, or lists all                            |
| `!security recovery list [next]`, `!security recover <case>`                      | Staff  | Lists open timeouts, bans and locks, and checks an unconfirmed one |

On the dashboard, Manage community is enough for all of this

## Limits

- A threshold is 1 to 100, and at least 2 for `channel-burst` and `raid-wave`. A window is 1 to 300 seconds, a timeout up to a year and a priority -100 to 100
- A server holds up to 100 rules, and 2,000 entries across all of them. One rule holds up to 1,000 entries of up to 200 characters
- A reply names the first 20 entries, channels or roles of a list and counts the rest
