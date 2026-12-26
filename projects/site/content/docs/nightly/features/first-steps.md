---
title: First steps
searchTitle: First steps with NeonFlux on a server
description: From the moment NeonFlux joins a Fluxer server to a first working feature, then permissions, the prefix, who may use what and the dashboard
---

NeonFlux does very little when it joins, because most features start off. A welcome for new members is the quickest one to turn on. In chat, the server owner or an Administrator can send every command below

## Set it up

### On the dashboard

1. Open the dashboard link in the note NeonFlux posted when it joined, and sign in with Fluxer. A note without a link means that the host set up no dashboard, and chat does the same
2. Open **Welcome**, **Greetings** and turn on **Welcome in a channel**
3. Choose the channel and select **Save** in the bar at the bottom. Whoever joins from now on is greeted

### In chat

1. Send `!help` in a channel for staff. NeonFlux answers with the commands the sender can use
2. Send `!welcome set #welcome Hi {user.mention}`. Whoever joins from now on is greeted
3. Send `!welcome preview` to see the greeting
4. Send `!setup` to see what else there is, sorted by what is on, what still needs a step and what is off

`!setup tickets`, or any other feature in place of tickets, names the next step for that feature and the permissions it lacks

## Example

```text
Mara: !setup tickets
NeonFlux: Tickets
          Off
          Next: Turn it on with `!ticket module on`
```

## What to turn on next

- **Warn, time out, kick and ban:** `!mod module on`, see [Moderation](./moderation.md)
- **Stop spam and bad links:** `!automod create spam spam delete`, see [Automod](./automod.md)
- **Let members pick roles:** `!roles post #roles "Pick a color" 🔵 @Blue 🟢 @Green`, see [Roles](./roles.md)
- **Have the rules accepted first:** `!verify set #rules @Member ✅ "Read the rules and react"`, see [Verification](./verification.md)
- **Give private help:** `!ticket category create support private none none`, see [Tickets](./tickets.md)
- **Reward activity with levels:** `!level module on`, see [Leveling](./leveling.md)
- **Count joins and messages:** `!stats on`, see [Statistics](./analytics.md)

A preset turns on several features at once, see [Presets](#presets)

## When NeonFlux does not answer

- **In one channel:** The NeonFlux role needs View channel, Send messages, Embed links and Read message history there
- **In every channel:** Somebody may have changed the prefix. `@NeonFlux help` answers with any prefix, and so does `!prefix`
- **Only `!health` answers:** NeonFlux cannot reach its data at the moment. Its host checks the database, Convex
- **Not even to those:** The bot is offline or set to another server. Its host finds the reason in [the bot's log](../self-hosting/bot.md#what-the-startup-log-says)
- **With a refusal:** The command needs a right the sender lacks, see [Who can use what](#who-can-use-what)

## Permissions NeonFlux needs

1. Send `!health permissions`. It names each permission NeonFlux lacks for the features that are on, and each role it should give but cannot
2. Turn those permissions on for the NeonFlux role in the server's role settings
3. Move the NeonFlux role above every role it gives out. A bot can only give roles that rank below its own

`!health` alone sums it up in three lines: Connection, Permissions and Safety. `!health safety` lists risky role settings, such as a dangerous permission that every member holds, each with its fix

`!health` looks at permissions for the whole server, not at what a single channel denies

## The prefix

Commands start with `!` until it is changed, for example with `!prefix ?`. A prefix is one to five of these characters: `! $ % & * + , . ? ~ ^ | : / -`. `!prefix` keeps working whatever the prefix is, so a forgotten one can be looked up. These guides write every command with `!`

## Who can use what

`!help` lists only the commands the member can use. What shows depends on the member's server permissions:

| Member                                                                                                        | Sees                                                                      |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Everyone                                                                                                      | Member commands such as `!help`, `!ping`, `!afk` and `!ticket`            |
| Kick members, Ban members, Time out members, Manage messages, Manage channels, Manage roles or Manage threads | Staff commands as well. Staff roles are still checked when a command runs |
| Manage community                                                                                              | Commands such as `!setup`, `!health`, `!recovery` and `!stats`            |
| Server owner and Administrators                                                                               | Every command                                                             |

In chat, changing settings usually needs the server owner or an Administrator, and each guide names the exceptions. On the dashboard, Manage community is enough for most changes. These need the owner or an Administrator there too:

- The DEFCON level, staff and support roles, anti-nuke, jail, the newcomer checklist, presets and the action of a security alert
- Posting or removing a ticket message, and taking back the roles of a role message or of autorole
- Changing, checking or forgetting a message that was sent, and forgetting a schedule
- Answering or deleting a suggestion, changing XP, moving one date of an event, deleting an ended event, taking a channel out of cleanup and resetting the member list order

Only the owner gives [bot-only staff rights](./staff-rights.md) and chooses which role may open cases

## The dashboard

**Home** lists what still needs a step and marks every feature that runs. Five areas hold the features: **Protect**, **Welcome**, **Talk**, **Play** and **Run**. A feature with several parts shows them as tabs. **Search** (Ctrl K, Cmd K or `/`) also finds a page by another word or by its chat command, such as birthday or token

- A switch that turns something on or off saves at once
- Every other change to settings waits in the bar at the bottom until **Save**. The text of the bar opens a list of what changes
- Creating, sending and deleting have a button of their own
- Unsaved changes stay in the browser tab, for up to 50 forms. The bar warns when an edit would be lost
- A change NeonFlux could not make shows under the settings with the reason, until a later try works or the line is closed
- **Sign out everywhere** in the account menu also ends the sign-ins on other devices

Chat and dashboard hold the same settings, and a change made in either place shows in the other

## Presets

A preset sets several features at once as a starting point: `gaming`, `support` and `creator` by kind of community, `relaxed`, `balanced` and `strict` by how closely NeonFlux watches. It deletes nothing and leaves channels and roles alone

1. Send `!preset show gaming`. The answer counts the changes and ends with a code. `!preset show gaming all` lists each change
2. Send `!preset apply gaming` with that code at the end

Applying one needs the server owner or an Administrator. On the dashboard, presets are in **Run**, **Presets**, and each shows its changes first

## Direct messages

A few commands work in a direct message (DM) with NeonFlux, such as `!ticket`, `!appeal` and `!backup`. There they always start with `!`, whatever the server's prefix is

On a bot that serves many servers, called [multi mode](../self-hosting/server-modes.md), a DM command has to name the server. `--server` and the server ID stand right after the command name every time, confirmations included, as in `!ticket --server 123456789012345678 review 1`. The [personal data](./your-data.md) commands never take it, because `!mydata` covers every server

## How it works

- NeonFlux answers in the channel where the command was sent, so a staff channel keeps setup private
- Answers notify nobody, except the one to `!escalate`, which notifies the author of the help post
- A mistyped command such as `!halp` gets one answer with up to five close matches
- The note on joining goes to the server's system channel, or to the first text channel NeonFlux can send in
- `!recovery` counts what failed or waits for a decision. `!recovery tickets` lists one area, and `!recovery tickets 1` shows how to fix one entry. Before a post is sent again, a look into its channel shows whether it arrived after all

## Commands

| Command                       | What it does                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `!help`                       | Lists the groups with a command the member can use                                           |
| `!help <group or feature>`    | Lists that group's commands, such as `!help support`                                         |
| `!<command> help`             | Shows a command's most used forms, such as `!custom help`. `!custom help all` lists the rest |
| `!setup`                      | Shows which features are on, need a step or are off                                          |
| `!setup <feature>`            | Shows one feature's state and next step                                                      |
| `!health`                     | Sums up the connection, missing permissions and safety warnings                              |
| `!health permissions`         | Lists each missing permission and each role that ranks too high                              |
| `!health safety`              | Lists each safety warning with its fix                                                       |
| `!recovery`                   | Counts work that failed or needs a step in each area                                         |
| `!recovery <area> [next]`     | Lists the problems in one area                                                               |
| `!recovery <area> <number>`   | Shows one problem with its next step                                                         |
| `!prefix`                     | Shows the prefix. The owner and Manage community can change it with `!prefix <value>`        |
| `!preset list`                | Lists the presets                                                                            |
| `!preset show <name> [all]`   | Counts what a preset would change now, or lists each change                                  |
| `!preset apply <name> <code>` | Applies the changes that were shown                                                          |

## Limits

- `!setup`, `!health`, `!recovery` and `!preset` need the server owner, an Administrator or Manage community
- A list with more pages ends with a `Next` line. The same command with `next` at the end shows the following page
- After a restart of the bot, lists start again from their first page
- A preset's code is good only for the changes it was shown with. When a setting changes in between, `!preset show` gives a new one
