---
title: Free games
searchTitle: Free game alerts on Fluxer
description: Announce limited-time PC games from Epic Games Store, Steam and GOG, including offers already running
---

When a paid PC game is free for a short time on the Epic Games Store, Steam or GOG, NeonFlux posts a card with the link and the deadline. Nothing is posted until a store is followed

## Set it up

### On the dashboard

1. Open **Talk**, **Feeds**, **Free games**
2. Choose the channel to **Post in** and the **Country of the store**. All **Stores** are on, and a click turns one off
3. Select **Follow**. The games that are free right now follow within a few minutes

Each store then has its own row, with its own channel and role to mention

### In chat

1. Send `!feed add epic DE #free-games`
2. Send `!feed add steam DE #free-games`
3. Send `!feed add gog DE #free-games`

`DE` is Germany. For the United States, it is `US`. The games that are free right now follow within a few minutes. This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !feed add epic DE #free-games
NeonFlux: Current and new Epic Games Store offers for DE go to #free-games. The first check can take a few minutes

#free-games: A card with the game, its picture, the old price, the deadline and a link to the store
```

## Which games appear

Full games that stay in the library after claiming them. Steam has two more choices on the dashboard:

- **Free weekends too** adds games that can be played for a few days
- **Add-ons for games you own too** adds free add-ons that need the main game

The deadline shows in each reader's own time. NeonFlux corrects the card when the deadline moves, and marks it once the offer is over

To mention a role with every new card, choose the **Role to mention** on the dashboard, or send `!feed add epic DE #free-games @Gamers`. `none` in its place stops that. Fluxer notifies the members only when anyone may mention the role, or when NeonFlux has **Mention everyone** in the channel

## Change or stop a store

- `!feed add steam DE #new-channel` moves a store. Games that are still free get a new card there, and the old cards stay as they are
- `!feed remove steam` stops a store. On the dashboard, that is **Remove store** under **Stop or change the country**
- A store can be followed for one country at a time. To change it, remove the store and follow it again
- Germany and the United States are the only countries to choose from. Servers elsewhere pick one of them, and the card then shows the price and the deadline of that country's store
- If the channel was deleted, or NeonFlux cannot see it or post there, the alerts stop. **Start again** in the store's row brings them back

Cards that were posted stay in the channel

## No game appears

`!feed status steam` shows the last check and how many full games are free right now. There can be none. `!feed test epic` posts a test card

- NeonFlux looks every 15 minutes, and tries again by itself when a store does not answer
- Cards wait while [DEFCON](./moderation.md) is below 3
- Epic reports its own offers. For Steam, NeonFlux asks [FreeSteamGames.now](https://www.freesteamgames.now/feeds/) for games on offer in the United States and has Steam confirm them for the chosen country, so an offer for one region only can be missed. GOG shows its giveaways on its home page, where NeonFlux reads them
- A store can refuse a game to a single account, for example because of its region

## Commands

| Command                                      | What it does                                         |
| -------------------------------------------- | ---------------------------------------------------- |
| `!feed add epic\|steam\|gog DE\|US #channel` | Follows a store, or moves and restarts its alerts    |
| `!feed status epic\|steam\|gog`              | Shows the last check, the free games and any problem |
| `!feed test epic\|steam\|gog`                | Posts a test card now                                |
| `!feed remove epic\|steam\|gog`              | Stops following a store                              |

## Limits

- NeonFlux needs View channel, Send messages and Embed links in the channel, and Read message history to keep its cards up to date
- Text and announcement channels only, no forums
- Each store counts toward the 10 sources a server can follow together with [Bluesky and X](./feeds.md)
