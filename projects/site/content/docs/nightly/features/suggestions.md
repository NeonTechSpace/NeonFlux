---
title: Suggestions
searchTitle: Set up suggestions with votes on Fluxer
description: Members post ideas as numbered cards that others vote on and staff move through states with a public reason
---

Members send an idea, NeonFlux posts it as a card and everyone votes with 👍 or 👎. The team answers with a state such as planned or declined, and why. Suggestions start off

## Set it up

### On the dashboard

1. Open **Talk**, **Support**, **Suggestions**
2. Choose the **Channel** and select **Save** in the bar at the bottom. Members can send `!suggest` with an idea in that channel

### In chat

1. Send `!suggest configure #suggestions`
2. Send `!suggest enable`. Members can send `!suggest` with an idea in that channel

Both need the server owner or an Administrator

## Example

```text
Jo: !suggest Add a movie night voice channel
NeonFlux: Suggestion #12 submitted. Its card appears in #suggestions shortly

Alex reacts with 👍
Mara: !suggest vote 12 up

Sam: !suggest status 12 planned Ships next week
NeonFlux (DM to Jo): Your suggestion #12 is now planned, with the reason and the server's name
```

## Answer a suggestion

On the dashboard, open an idea under **What members suggested**, choose what happens with it, write why and select **Update suggestion**. In chat, `!suggest status 12 planned Ships next week` does the same. Both need the owner or an Administrator, and the reason is public

| State          | Members can vote | What it means                    |
| -------------- | ---------------- | -------------------------------- |
| `under-review` | Yes              | Every new suggestion starts here |
| `planned`      | Yes              | It will happen                   |
| `completed`    | No               | It is done                       |
| `declined`     | No               | It will not happen               |

The author gets a DM about a change someone else made. A completed or declined suggestion can go back to another state. One its author withdrew stays closed

## Votes

- Adding 👎 while holding 👍 changes the vote, and taking the last reaction away removes it
- A vote sent as a command stays until the member sends `clear` or reacts again
- Authors can vote for their own idea, and votes stay when the voter leaves
- The card shows totals. Nobody can list who voted
- When a vote is refused, a note under the card says why and goes after 15 seconds
- A reaction changed while NeonFlux was offline counts at the member's next reaction there, or when an Administrator sends `!suggest recount 12`

## Use a forum

The channel can be a forum or media channel. Every suggestion then has its own post to discuss it in, with a tag that follows its state

Members open a new post, and NeonFlux replies there with the card. They can also send `!suggest` in any post, and NeonFlux creates one for the idea

- NeonFlux needs Manage channels to add its five tags: Under review, Planned, Completed, Declined and Withdrawn. Without it, they can be added by hand. A forum holds at most 20 tags, and these five must not be limited to moderators
- To answer members' own posts, NeonFlux needs Send messages in threads and Manage threads
- When a post is deleted, its suggestion stays without a card until `!suggest replace 12` creates a new post
- To allow only the command, take Send messages in the forum away from members and leave Send messages in threads
- The idea is the title and first message together, up to 2,000 characters. Posts by bots and webhooks are left alone
- When a post cannot become a suggestion, NeonFlux replies there with the reason
- Posts made while NeonFlux was offline become suggestions once it is back, for up to 23 hours

## Commands

All of these work only in the channel for suggestions, except `configure`, `enable`, `disable` and `settings`

| Command                                                                        | Who      | What it does                                                                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------- |
| `!suggest <text>`                                                              | Everyone | Posts a suggestion of two words or more, up to 2,000 characters             |
| `!suggest submit <text>`                                                       | Everyone | The same, for a text that starts with a word used here, such as list        |
| `!suggest vote <number> up\|down\|clear`                                       | Everyone | Votes, or takes the vote back                                               |
| `!suggest list [state] [next]`                                                 | Everyone | Lists suggestions, ten at a time                                            |
| `!suggest show <number>`                                                       | Everyone | Shows one suggestion with its votes                                         |
| `!suggest mine <number>`                                                       | Everyone | Shows the member's own vote                                                 |
| `!suggest withdraw <number> [confirm]`                                         | Author   | Withdraws a suggestion for good. Asks first without `confirm`               |
| `!suggest status <number> under-review\|planned\|completed\|declined <reason>` | Admins   | Changes the state with a public reason of up to 500 characters              |
| `!suggest configure #channel\|none`                                            | Admins   | Sets the channel. `none` clears it and turns suggestions off                |
| `!suggest enable`, `!suggest disable`                                          | Admins   | Turns suggestions on, or stops new ones, votes and cards and keeps the data |
| `!suggest settings`                                                            | Admins   | Shows the settings and cards that could not be posted                       |
| `!suggest publication <number>`                                                | Admins   | Shows whether a card was posted                                             |
| `!suggest recount <number> [next]`                                             | Admins   | Counts the reactions on a card again                                        |
| `!suggest reconcile <number> [confirm]`                                        | Admins   | Checks a card NeonFlux could not confirm                                    |
| `!suggest replace <number> [confirm]`                                          | Admins   | Posts a card again after its message or forum post was deleted              |
| `!suggest forget <number> [confirm]`                                           | Admins   | Deletes the stored data of a closed suggestion. The card stays              |

On the dashboard, Manage community is enough to choose the channel. States, deleting and clearing the channel need the owner or an Administrator there too

## Limits

- NeonFlux needs View channel, Send messages, Embed links, Add reactions and Read message history in the channel
- Members need to see the channel and its history. Where [rules](./verification.md) have to be accepted first, that comes before suggesting and voting
- A card follows a vote or a new state within a few seconds
- While [DEFCON](./moderation.md) is below 3, nobody can suggest or vote, and cards change again once it is back at 3
- A completed, declined or withdrawn suggestion is deleted after 180 days. Its card stays
- A server can use 10,000 member commands and 1,000 staff commands for suggestions a day
- Only the latest reason is kept
- Editing or deleting the message with the command, or a member's forum post, changes neither the idea nor a vote
