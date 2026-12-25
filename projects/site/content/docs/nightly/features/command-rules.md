---
title: Command rules
searchTitle: Limit bot commands to channels and roles
description: Limit built-in NeonFlux commands to specific Fluxer channels or roles while keeping core safety and setup commands available
---

A rule keeps a command in certain channels or for certain roles, such as `!rank` only in #bot-commands. Without a rule, a command works everywhere

## Set it up

### On the dashboard

1. Open **Talk**, **Commands**, **Who may use what**
2. Choose the **Command**, and the channels or roles it should be limited to
3. Select **Add rule**

### In chat

1. Send `!commands rule rank channels #bot-commands`. `!rank` works only there

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !commands rule rank channels #bot-commands
Sam: !commands rule giveaway roles @Events
Rin: !rank
NeonFlux: !rank works in #bot-commands
```

## Channels and roles

- A rule can name channels, roles or both. With both, the channel and the role have to fit
- Sending the command again replaces the list. `!commands rule rank channels all` removes one limit, and `!commands rule rank clear` removes the rule
- Threads and forum posts count as their channel. A category in a rule never fits, so channels have to be named one by one
- The owner and Administrators are never limited, and neither are commands in a DM

A rule only takes away. A member still needs the permission the command asks for

## How it works

- A rule covers all forms of a command, so one on `voice` covers `!voice lock` too. `!rank` and `!level` are separate commands
- A member who is refused gets one line, at most once a minute for the same command. `!help` still lists the command
- Pages on the website and the controls card in a voice room are not commands, so rules do not touch them
- A change in chat works at once, and one from the dashboard within 30 seconds
- Turning a feature off and similar controls ignore rules, so staff can always reach them

## Commands without rules

These always work, so nobody can lock staff out of safety and setup by accident:

`!commands`, `!help`, `!prefix`, `!defcon`, `!security`, `!mod`, `!automod`, `!lockdown`, `!antinuke`, `!jail`, `!appeal`, `!logs`, `!alerts`, `!invites`, `!recovery`, `!setup`, `!health`, `!preset`, `!backup`, `!export`, `!ticket`, `!verify`, `!milestone`, `!cleanup`, `!report` and `!mydata`

## Commands

| Command                                            | What it does                       |
| -------------------------------------------------- | ---------------------------------- |
| `!commands rule <command> channels <#channels...>` | Limits a command to these channels |
| `!commands rule <command> roles <@roles...>`       | Limits a command to these roles    |
| `!commands rule <command> channels all`            | Removes the channel limit          |
| `!commands rule <command> roles all`               | Removes the role limit             |
| `!commands rule <command> clear`                   | Removes the rule                   |
| `!commands rules [next]`                           | Lists the rules, eight at a time   |
| `!commands show <command>`                         | Shows the rule of one command      |

## Limits

- Up to 25 rules, each with up to 500 channels and 250 roles
- A command whose only channel was deleted is refused everywhere until the rule is changed
- A [custom command](./custom-responses.md) has limits of its own and takes no rule. None can be named `commands`
