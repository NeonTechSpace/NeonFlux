---
title: Boards
searchTitle: Set up a starboard on Fluxer
description: Repost Fluxer messages to a starboard, clownboard or custom board channel once reactions pass a chosen threshold, with channel and visibility rules
---

When enough members react to a message with ⭐, NeonFlux reposts it in a channel for the best messages. That is often called a starboard. Any other emoji works too, and a server can have several boards. Boards start off

## Set it up

### On the dashboard

1. Open **Play**, **Highlights**, **Boards** and turn on the switch at the top
2. Choose the **Emoji**, how many reactions a message needs and the **Channel for the posts**
3. Select **Create board**. The next message that gets enough reactions appears in that channel

### In chat

1. Send `!board add stars ⭐ #starboard`. A message needs three ⭐ to get there
2. Send `!board module on`. The next message that gets them appears in #starboard

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !board add stars ⭐ #starboard
Sam: !board module on

Rin: The cat learned to open the door
Alex, Kai and Jo react with ⭐
#starboard: A card with Rin's name, the text, ⭐ 3 and a link to the message
```

## Change a board

- `!board set stars threshold 5` changes how many reactions a message needs
- `!board set stars emoji 🌟` and `!board set stars channel #best-of` change the rest
- `!board ignore add stars #staff-chat` leaves a channel and its threads out
- `!board set stars self on` counts the author's own reaction, and `!board set stars bots on` lets messages of bots and webhooks onto the board. Both start off
- `!board add clowns 🤡 #clownboard` adds a second board

On the dashboard, open the board in the list. The last three are under **More options**

## Private channels stay private

NeonFlux never reposts a message to a board that people can read who could not read the message itself. It compares the roles and permissions of both channels first

- Private threads and [tickets](./tickets.md) are never reposted, and neither are messages from adult channels, unless the board is an adult channel too
- A private board works for a private channel with the same readers

When permissions change later, a post that already stands is checked again with the next reaction on its message

## How it works

- Each board posts a message once. The number on the card follows within a minute, and the post stays when reactions are taken away
- Reactions by bots never count, and messages in a board's own channel are left out
- Deleting the original message deletes its post. So does [`!mydata delete`](./your-data.md) by its author
- The card shows the first picture, but none that is hidden as a spoiler or marked as adult. It notifies nobody. A text the [automod](./automod.md) word rules would catch is left out, and the link stays
- When the channel is gone or NeonFlux may not write there, the board stops and a note goes to the server. `!board set stars channel #starboard` brings it back

## Commands

| Command                                          | What it does                                           |
| ------------------------------------------------ | ------------------------------------------------------ |
| `!board add <name> <emoji> #channel [reactions]` | Adds a board                                           |
| `!board module on\|off`                          | Turns all boards on or off                             |
| `!board list`, `!board show <name>`              | Lists the boards, or shows one                         |
| `!board set <name> threshold <1-100>`            | Sets how many reactions a message needs, 3 by default  |
| `!board set <name> emoji <emoji>`                | Changes the emoji                                      |
| `!board set <name> channel #channel`             | Changes the channel. Earlier posts stay where they are |
| `!board set <name> self on\|off`                 | Counts an author's own reaction                        |
| `!board set <name> bots on\|off`                 | Lets messages of bots and webhooks onto the board      |
| `!board ignore add\|remove <name> #channel`      | Leaves a channel out, or takes it back in              |
| `!board remove <name>`                           | Removes a board. Its posts stay                        |

Every `set` also starts a board again that had stopped

## Limits

- Up to 5 boards, each with up to 25 channels left out
- NeonFlux needs View channel, Send messages and Embed links in the board's channel, which has to be a text or announcement channel
- The emoji is an ordinary one or a custom one
- A card shows up to 2,000 characters
- A board remembers its latest 1,000 posts. The number on older ones no longer changes, and they stay when the original is deleted
- A post that was not confirmed is never sent again. [`!publish reconcile` or `!publish resolve`](./messages.md) settles it
- While [DEFCON](./moderation.md) is below 3, new posts wait
- A bot that reaches its [usage limit](../self-hosting/optional-services.md#bill-guard-budget) stops checking reactions for a while
