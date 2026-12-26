---
title: Sticky messages
searchTitle: Sticky messages on Fluxer
description: Keep a message at the bottom of a channel, add a dashboard link to the sidebar, and set the member list order
---

A sticky message always stays the last one in its channel, so nobody misses it. When members write, NeonFlux posts it again and removes the old copy. There is none until one is added

This page also covers the [dashboard link](#dashboard-link) in the channel list and the [order of the member list](#member-list-order)

## Set it up

### On the dashboard

1. Open **Talk**, **Messages**, **Sticky**
2. Choose the **Channel** and write the text
3. Select **Add sticky**. The message appears in the channel

### In chat

1. Send `!sticky add #questions Read the pinned rules before asking`. The message appears in the channel

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !sticky add #questions Read the pinned rules before asking
#questions: Read the pinned rules before asking

Jo (in #questions): How do I change my name color?
#questions: Read the pinned rules before asking
```

## Busy channels

In a busy channel, the message comes back at most every 30 seconds. `!sticky interval #questions 120` makes that two minutes, from 10 seconds to an hour. Members who write in between lead to one more post when the time is over

Messages by bots and webhooks, and messages in the channel's threads, move nothing

## Dashboard link

A link in the server's channel list that opens this server's page on the dashboard. Everyone who sees the channel can open the address, and the dashboard still checks who signs in

- **On the dashboard:** Open **Run**, **General**, **Dashboard link** and select **Add link**
- **In chat:** Send `!sidebar add`. A name of its own goes in quotes, as in `!sidebar add "Dashboard"`

NeonFlux needs Manage channels. A self-hosted bot also needs the [website address](../self-hosting/dashboard.md) set. After that address changes, `!sidebar set "Dashboard"` points the link to the new one

## Member list order

Fluxer groups members under each role that is shown separately. This changes the order of those groups and nothing about permissions

- **On the dashboard:** Open **Welcome**, **Roles**, **Member list order**, drag the roles into order and select **Save order**
- **In chat:** `!memberlist` shows the groups. `!memberlist set @Admin @Moderator @Helper` sets their order, naming every one of them, top first

`!memberlist move @Helper 1` moves one role to the top. `!memberlist reset` goes back to the order of the roles

Besides Manage community, this needs Manage roles, for the member and for NeonFlux. NeonFlux moves only roles below its own highest role, and below the member's highest role unless they own the server. The others keep their place, and if there is no room around them, NeonFlux names them and changes nothing

## Commands

| Command                               | What it does                                                              |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `!sticky add #channel <text>`         | Adds a sticky message or replaces its text, and posts it at once          |
| `!sticky interval #channel <10-3600>` | Sets the shortest time between two posts, in seconds                      |
| `!sticky remove #channel`             | Stops it and deletes its last copy. Works for a deleted channel too       |
| `!sticky list`                        | Shows the sticky messages and their times                                 |
| `!sidebar`                            | Shows the link and the address it opens                                   |
| `!sidebar add ["name"] [category-ID]` | Adds the link, named `NeonFlux dashboard` unless a name is given          |
| `!sidebar set "name"`                 | Renames the link and points it to the current address                     |
| `!sidebar remove`                     | Deletes the link                                                          |
| `!memberlist`                         | Shows the role groups, top first                                          |
| `!memberlist set @role @role...`      | Sets the whole order, naming each role once                               |
| `!memberlist move @role <position>`   | Moves one role, where 1 is the top                                        |
| `!memberlist reset`                   | Follows the order of the roles again. Needs the owner or an Administrator |

At [DEFCON](./moderation.md) 1, these commands are refused

## Limits

- Up to five sticky messages, one per channel, in text or announcement channels
- The text has up to 2,000 characters. Mentions in it notify nobody
- NeonFlux needs View channel and Send messages in the channel
- When NeonFlux may no longer post in the channel, or the channel was deleted, the message stops. NeonFlux posts one note in the server, and the message starts again once it is saved again
- An old copy that could not be deleted is tried again with the next post. After a restart, one can stay behind and has to be deleted by hand
- A bot that reaches its [usage limit](../self-hosting/optional-services.md#bill-guard-budget) pauses sticky messages first, together with other optional work
- Fluxer changes the member list role by role. After an interruption, `!memberlist` shows how far it came
