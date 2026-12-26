---
title: Custom commands
searchTitle: Custom commands and auto replies on Fluxer
description: Add custom commands and automatic replies to a Fluxer server, and set the prefix, reply style, bot nickname and away status
---

A custom command is one the server makes up, such as `!rules`, and NeonFlux answers it with a saved text. An automatic reply answers when a message holds certain words, without any command. Both start off

This page also has the [prefix, reply style and nickname](#prefix-reply-style-and-nickname) of NeonFlux and the [away status](#away-status) of members

## Set it up

### On the dashboard

1. Open **Talk**, **Commands**, **Custom commands**
2. Type the **Command**, such as `rules`, and the message it answers with
3. Select **Create command**
4. Turn on the switch at the top of the page. `!rules` works in every channel

**Automatic replies** next to it works the same way, with the words to look for in place of the command

### In chat

1. Send `!custom create rules text "Be kind and stay on topic"`
2. Send `!custom module on`. `!rules` works in every channel

This needs the server owner or an Administrator

## Example

```text
Sam: !custom create rules text "Please read the rules, {args|everyone}"
Sam: !custom module on
Rin: !rules Alex
NeonFlux: Please read the rules, Alex
Rin: !rules
NeonFlux: Please read the rules, everyone

Sam: !auto create join contains "how do I join" text "Open the form in #apply, {user.name}"
Sam: !auto module on
Alex: hey, how do I join?
NeonFlux: Open the form in #apply, Alex
```

## Automatic replies

`contains` answers when the words are anywhere in the message, and `exact` only when the message is nothing else. Upper and lower case make no difference. Messages that start with the server's prefix are commands and never set one off

A message gets one answer at most. When several fit, the one with the higher priority wins, then `exact` before `contains`, then the name that comes first in the alphabet

`!auto test how do I join` shows which one would answer in that channel, and posts nothing for members. On the dashboard, **Try a sentence** under **More options** checks one reply

## Names in the answer

These words in curly brackets are filled in when NeonFlux answers:

| Placeholder      | Fills in                                                            |
| ---------------- | ------------------------------------------------------------------- |
| `{user.name}`    | The member's name as the server shows it                            |
| `{user.mention}` | A mention of the member                                             |
| `{args}`         | What the member wrote after the command. Empty in automatic replies |
| `{user.id}`      | The member's ID                                                     |
| `{channel.id}`   | The channel's ID                                                    |
| `{server.id}`    | The server's ID                                                     |

When nothing is written after the command, `{args}` leaves a gap. `{args|everyone}` says "everyone" there instead. On the dashboard, that text has a field of its own below the message

An answer can also be an embed, which is a card with a title, a text and a color: `!custom create rules embed "Rules" "Be kind and stay on topic" "#3d66b8"`

## Where, for whom and how often

A command or reply works everywhere and for everyone, and the same member has to wait 5 seconds before it answers them again. Someone who sends a command too early reads once when it works again

- `!custom update rules channels #general #help` limits it to channels, and `!custom update rules channels all` removes the limit
- `!custom update rules roles @Member` limits it to roles. With both limits, the channel and the role have to fit
- `!custom update rules cooldown 60` sets the wait. `0` removes it

On the dashboard, these are **Where and for whom** and **More options** of a command

## Prefix, reply style and nickname

On the dashboard, all three are in **Run**, **General**. In chat, they need the server owner, an Administrator or Manage community

- **Prefix:** `!prefix ?` makes commands start with `?`. It is one to five of the characters `! $ % & * + , . ? ~ ^ | : / -`. `!prefix` always works, so a forgotten prefix can be found again
- **Reply style:** `!replies text` turns the boxes around longer answers into plain text, and `!replies embed` brings them back
- **Nickname:** `!nickname set Neon Helper` changes the name NeonFlux has in the server, and `!nickname reset` removes it. NeonFlux needs Change own nickname

A change in chat works at once. A prefix or reply style from the dashboard can take 30 seconds

## Away status

`!afk Lunch` tells everyone who mentions the member that they are away, and why. Without a reason, it says `Away`. The member's next message ends it. A channel hears about the same person at most every five minutes

## Commands

`!auto` takes the same forms as `!custom`. Text with spaces needs the quotes

| Command                                                       | What it does                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| `!custom create <name> text "reply"`                          | Makes a command that answers with text                      |
| `!custom create <name> embed "title" "description" [#RRGGBB]` | Makes one that answers with an embed                        |
| `!auto create <name> exact\|contains "words" text "reply"`    | Makes an automatic reply. `embed` works here too            |
| `!custom module on\|off`                                      | Turns custom commands on or off for the server              |
| `!custom list [next]`, `!custom show <name>`                  | Lists them or shows one                                     |
| `!custom enable\|disable\|delete <name>`                      | Turns one on or off, or deletes it                          |
| `!custom update <name> response text "reply"`                 | Changes the answer. `embed "title" "description"` works too |
| `!custom update <name> channels #channel...\|all`             | Limits it to channels                                       |
| `!custom update <name> roles @role...\|all`                   | Limits it to roles                                          |
| `!custom update <name> cooldown <0-3600>`                     | Sets the wait for the same member, in seconds               |
| `!auto update <name> trigger exact\|contains "words"`         | Changes the words                                           |
| `!auto update <name> priority <-100 to 100>`                  | Changes which one goes first when several fit, 0 by default |
| `!auto test <text>`                                           | Shows which automatic reply would answer                    |
| `!prefix [value]`                                             | Shows the prefix. Managers can change it                    |
| `!replies [embed\|text]`                                      | Shows the reply style. Managers can change it               |
| `!nickname [set <name>\|reset]`                               | Shows the nickname. Managers can change it                  |
| `!afk [reason]`                                               | Sets an away status                                         |
| `!ping`                                                       | Checks that NeonFlux answers                                |

On the dashboard, Manage community is enough for custom commands and automatic replies too

## Limits

- Up to 100 custom commands and automatic replies together
- Names have up to 32 lowercase letters, digits, `-` and `_`. Names of built-in commands, such as `help`, are taken
- The [short moderation commands](./moderation.md#short-commands), such as `ban`, and also `report` and `previews` can be used as names. The custom command then answers instead of the built-in one while it is on
- An answer has up to 2,000 characters. In an embed, the title has up to 256 and the text up to 4,000
- The words of an automatic reply have up to 200 characters
- Up to 500 channels and 250 roles per command or reply
- An answer that could not be sent is not repeated, and the wait still counts
- A nickname has up to 32 characters, and an away reason up to 200
