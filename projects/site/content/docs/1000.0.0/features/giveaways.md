---
title: Giveaways
searchTitle: Set up giveaways on Fluxer
description: Run Fluxer giveaways from a reaction card with optional role requirements, cryptographic random winner draws and rerolls when the timer finishes
---

A giveaway is a card with a prize and an end time. Members enter by reacting with 🎉, and NeonFlux draws the winners when the time is up. Giveaways start off

## Set it up

### On the dashboard

1. Open **Play**, **Events**, **Giveaways** and turn on the switch at the top
2. Enter the prize, how long it runs, how many win and the **Channel**
3. Select **Start giveaway**. The card appears in the channel

### In chat

1. Send `!giveaway module on`
2. Send `!giveaway start 1d 2 #events Game key`. The card appears in #events, and two winners are drawn after a day

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !giveaway start 1d 2 #events Game key
#events: A card for the game key, with the reaction 🎉 and the time it ends

Rin reacts with 🎉
Alex reacts with 🎉

(a day later)
#events: The card names Rin and Alex as winners, and a reply to it mentions both
NeonFlux (DM to Rin): Says that Rin won the game key
```

## Limit who can win

`!giveaway role @Regular` lets only members with that role win. On the dashboard, that is **Role needed to win**. It counts for giveaways started from then on, and `!giveaway role none` removes it

Members without the role can still react, but are left out of the draw. When the role is deleted, the draw waits until staff send `!giveaway end 1`, which draws without the role, or cancel it. Until another role or `none` is set, no new giveaway can start

## Draw early, again or not at all

- `!giveaway end 1` draws the winners now
- `!giveaway reroll 1` draws again, and leaves out everyone who won it before. A number at the end, as in `!giveaway reroll 1 2`, draws that many
- `!giveaway cancel 1` ends it without winners, and the card says so

On the dashboard, the same is in the giveaway's row. Each of them needs a tick first, since none can be taken back

## How winners are drawn

1. NeonFlux reads everyone who reacted with 🎉 and leaves out bots and earlier winners
2. It shuffles them with the kind of random numbers used for encryption
3. It takes the first ones who are still members and have the role, if one is needed

The card then names the winners, a reply to the card mentions them, and every winner gets a DM. `!giveaway show 1` names those a DM did not reach. When Fluxer does not answer during a draw, NeonFlux tries again later, so nobody loses their entry

## Commands

| Command                                               | What it does                                              |
| ----------------------------------------------------- | --------------------------------------------------------- |
| `!giveaway start <length> <winners> #channel <prize>` | Starts one. A length is written like `30m`, `12h` or `7d` |
| `!giveaway end <number>`                              | Draws the winners now                                     |
| `!giveaway reroll <number> [count]`                   | Draws new winners                                         |
| `!giveaway cancel <number>`                           | Ends one without winners                                  |
| `!giveaway list [next]`                               | Lists the giveaways and their numbers                     |
| `!giveaway show <number>`                             | Shows one with its winners and any problem                |
| `!giveaway settings`                                  | Shows whether giveaways are on and the role needed        |
| `!giveaway module on\|off`                            | Turns giveaways on or off                                 |
| `!giveaway role @role\|none`                          | Sets the role a member needs to win                       |

Changes, starts, draws and cancels are listed on the dashboard in **Run**, **History**, **Changes**

## Limits

- Clearing the reactions of a card clears its entries too. NeonFlux puts its 🎉 back, so members can enter again
- NeonFlux needs View channel, Send messages, Add reactions and Read message history in the channel, which has to be a text or announcement channel
- Up to 25 at once, each with 1 to 20 winners and a length from 1 minute to 60 days
- A prize has up to 256 characters on one line. A prize the [automod](./automod.md) word rules would catch is refused
- A draw reads up to 5,000 entries, those of the oldest accounts first. The card says so when there were more
- With all its new draws, a giveaway has at most 50 winners
- None can start while [DEFCON](./moderation.md) is below 3. Draws wait while it is, and while giveaways are off
- When the card or its channel is deleted, the giveaway ends without winners
- NeonFlux never posts a card twice. When it cannot tell whether one arrived, `!recovery` shows what to do
- A finished giveaway is forgotten after 90 days
