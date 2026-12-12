---
title: Free games
description: Announce limited-time PC games from Epic Games Store and Steam, including offers already running
---

Free games posts a card with a direct store link and the deadline in each reader's local time. No store login, social account or notification role is needed

## Start alerts

1. Give NeonFlux View channel, Send messages, Embed links and Read message history in a text or announcement channel
2. Open **Messaging → Free games** and choose Germany or the United States for each store
3. Choose the channel and start alerts for each store separately. The first check includes current offers, even if they started days ago

Server managers can also start both stores in chat. Replace `DE` with `US` for the United States

```text
!feed add epic DE #free-games
!feed add steam DE #free-games
```

Each store uses one of the ten source slots shared with [Bluesky and X feeds](./feeds.md). Only one region per store can be active on a server

## Which offers appear

By default, cards announce full PC games that stay in the library after claiming. Steam has two independent options under **Optional alerts** for temporary free weekends and free DLC that requires the base game

Checks normally run every 15 minutes. Epic supplies its own promotions. [FreeSteamGames.now](https://www.freesteamgames.now/feeds/) supplies Steam candidates from a US catalog, so regional exclusives can be missed. Steam confirms the offer and its deadline for the selected region. Individual accounts may have additional restrictions

While alerts stay active in the same channel, NeonFlux updates changed deadlines and marks expired cards in place. Restoring settings can announce active offers. Stopping alerts leaves existing messages in place

## Check or stop alerts

- `!feed status steam DE` shows the last check and the number of full games available. A successful check can find none
- `!feed test epic DE` posts a labelled test in the selected channel
- `!feed remove steam DE` stops that store. Stop it before changing regions

If the destination disappears or loses permissions, fix the channel and restart alerts. Store errors appear in the dashboard and NeonFlux retries automatically
