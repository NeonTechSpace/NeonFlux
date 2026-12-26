---
title: Member reports
searchTitle: Let members report messages on Fluxer
description: Let Fluxer members report a message to staff in private, with one card per message that deletes, times out or closes it by reaction
---

A member replies to a message with `!report` and a reason. The command disappears at once, and staff get a card in a channel only they can read. Reports are off until that channel is chosen

## Set it up

### On the dashboard

1. Open **Protect**, **Moderation**, **Reports**
2. Under **Send reports to**, choose a text channel only staff can read
3. Select **Save** in the bar at the bottom. Members can report from then on
4. If the page says that moderation is off, select **Turn it on** and turn on the first switch under **Staff**. Staff can then act from the card

### In chat

1. Send `!report channel #reports`, with a text channel only staff can read. Members can report from then on
2. Send `!mod module on`, so staff can delete the message or time its author out from the card

## Example

```text
Rin:   (replies to a message) !report posts the same insult every day
       (the command disappears)
Bot:   (to Rin, in a direct message) Thank you. Staff have your report, and nobody else can see it
Bot:   (in #reports, a card with the message, its author and Rin's reason)
Mod:   (reacts with 🗑️)
Bot:   (the card now says: Message deleted, case #42)
```

## Two ways to report

- Reply to the message with `!report`. A reason can follow
- Send NeonFlux a direct message with the message's link and a reason, which writes nothing in the server

The answer comes by direct message. When a member's direct messages are closed, a short note in the channel says only whether it worked, never that it was a report, and goes away after 10 seconds. NeonFlux leaves the deleted command out of the [logs](./logs.md) it posts

## The staff card

Each reported message has one card with its text, a link, its author, who reported it and why, and how many cases the author already has. More reports of the same message update that card, which names the newest five members and counts the rest. A new report of a message that is marked handled opens it again with a new card

| Reaction | What it does                             |
| -------- | ---------------------------------------- |
| 🗑️       | Deletes the message                      |
| ⏳       | Times the author out for 1 hour          |
| ✅       | Marks the report handled, without a case |

🗑️ and ⏳ open a [moderation](./moderation.md) case of the author and work like the commands: Moderation has to be on, and the staff member needs the `moderation` staff role and the same Fluxer permission and rank. ✅ needs the staff role and Manage messages. NeonFlux takes back a reaction it cannot follow and says why

## Who can be reported

Messages of members, other bots and webhooks can be reported. A report about the server owner or staff is refused, because staff can read the card and would see who sent it. The member is asked to tell the owner or another member of staff directly. Staff here means a role from [who may do what](./moderation.md#who-may-do-what) or one of the permissions Administrator, Manage community, Manage messages, Time out members, Kick members and Ban members

## False reports

`!report block @member` ignores a member's reports, and `!report unblock @member` takes them again. The member is told that staff turned reports off for them. `!report limit 3` lowers how many reports a member can send per hour

## When a report cannot reach staff

A card names who reported, so a channel can be chosen only when staff alone can read it. That means every role that sees it holds a staff permission, as for a [lockdown](./lockdown.md#which-channels-are-locked), or is named with `!mod staff`. A channel opened to other members later keeps working, and `!report status` and `!health` say so

NeonFlux never posts a card where everyone can read it. When the staff channel becomes public later, or NeonFlux cannot post there, reports are kept and get their cards once that is fixed. Until then, the member is asked to tell staff directly. The dashboard's **Home**, `!setup` and `!report status` show the problem to staff

NeonFlux needs View channel, Send messages, Embed links, Read message history and Add reactions in the staff channel, and Manage messages where members chat

## Commands

| Command                         | What it does                                                             | Who      |
| ------------------------------- | ------------------------------------------------------------------------ | -------- |
| `!report [reason]`              | Reports the message it replies to                                        | Everyone |
| A message link and a reason     | Reports that message, sent to the bot in a direct message                | Everyone |
| `!report status`                | Shows the staff channel, the limit, and open, waiting and blocked counts | Staff    |
| `!report block @member`         | Ignores a member who sends false reports                                 | Staff    |
| `!report unblock @member`       | Lets the member report again                                             | Staff    |
| `!report blocks [next]`         | Lists the blocked members                                                | Staff    |
| `!report channel #channel\|off` | Chooses the staff channel, or turns reports off                          | Admins   |
| `!report limit <1-20>`          | Sets how many reports a member can send per hour                         | Admins   |

On the dashboard, Manage community is enough to choose the channel and the limit

## Limits

- A member can send 15 reports per hour unless the limit is changed, and reports each message once
- A reason has up to 300 characters, and a card quotes up to 1,000 characters of the message
- Up to 500 members can be blocked
- A report is deleted 30 days after its last one, and its card's reactions stop working then
- Members who are timed out or jailed cannot report
- Reports keep working at DEFCON 2 and pause at DEFCON 1
- A report typed in the server passes automod like any message. One that quotes a blocked word is better sent as a direct message
- Without Manage messages the report still arrives, and the member is asked to delete the command
- After a change of the staff channel, reactions work only on cards in the new channel
- A server's own [custom command](./custom-responses.md) named `report` answers instead of `!report` while it is on. Reports by direct message still work, and renaming the custom command frees `!report`
