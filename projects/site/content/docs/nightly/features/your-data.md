---
title: Your data
description: Inspect, export and delete personal data stored by NeonFlux across every Fluxer server in a direct message, with a preview before confirmed erasure
---

Every member can see what NeonFlux stores about them, download it and delete it, for every server at once. It works in a direct message with the bot, and staff have nothing to set up

## Set it up

1. Send NeonFlux `!mydata` as a direct message. It answers with a numbered list of servers that hold something
2. Send `!mydata 1` to see what the first server holds
3. Send `!mydata export` for a file with everything, or `!mydata delete 1` to see what can be deleted there
4. To delete it for good, send `!mydata delete 1 confirm`

## Example

```text
Rin:   !mydata
Bot:   (a numbered list of servers with a record count for each)
Rin:   !mydata 1
Rin:   !mydata delete 1
Bot:   (shows what deleting removes and what stays, with the exact confirm command)
Rin:   !mydata delete 1 confirm
```

## What deleting removes

- AFK status, reminders and custom command cooldowns
- XP, with its message records and staff corrections
- The member's profile and showcase records
- Greeting records, the accepted rules and the finished newcomer checklist
- Role picker checks, and birthday and anniversary sign-ups
- Ticket drafts, event replies and suggestion votes
- Places in open groups, and closed suggestions
- Reports the member sent, while the staff card stays
- The member's XP in backup checks NeonFlux still holds. A backup file the owner saved keeps it, and a restore leaves it out
- Board posts of the member's messages, as far as they can still be removed, and their ID among the winners of giveaways
- Log records of the member's edited and deleted messages, joins, departures and changes, and records of Fluxer's activity log about the member

Someone who deletes the accepted rules has to accept them again. A seat in an event goes to the next person on the waitlist

Messages the bot already sent stay, such as greetings, event cards, showcases and log posts. A showcase's message goes only when the showcase is deleted on the website first

## What stays, and why

NeonFlux explains each item in its answer:

- Moderation cases, corrections and appeals protect the server. They stay for the time the server chose, or until the owner erases their text
- A reported message stays with its report until 30 days after the last one, without the name of who sent it. Staff can keep a member blocked from reporting
- Tickets are shared with staff. A closed ticket's private content expires after the time the server chose, 30 days by default
- Roles NeonFlux gave stay on record while the member is in the server. That goes 30 days after they left, or right away when they ask after leaving
- A running [jail](./jail.md) keeps the roles the member gets back, until the release
- A voice room, an open group or a running giveaway of the member stays until it ends
- An open suggestion stays while staff review it. `!suggest withdraw` ends that, and deleting again removes it
- Birthday and anniversary posts stay on record for 30 days, and the celebrated years for 400 days, so no year is celebrated twice
- A greeting or log post that is being sent right now, and a board post Fluxer did not confirm, stay until that is settled
- Security records end on their own and are not listed: spam counts within minutes, cached invites within a day, anti-nuke incidents within 180 days and watchlist entries within a year
- NeonFlux keeps that the member deleted their data and when, so that a restored backup does not bring their XP back

## How it works

- A number means the server at that place in the last list. A server ID works in its place, also for a server the list left out
- Deleting works only right after the preview of that server, and cannot be undone
- The server's managers see in **Run**, **History**, **Changes** that a member deleted data and from which features, never the data itself

## Commands

| Command                                        | What it does                                                |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `!mydata [next]`                               | Lists the servers that hold the member's data, 10 to a page |
| `!mydata <number or server ID>`                | Shows what is stored in that server, by feature             |
| `!mydata export [server ID] [next]`            | Sends the data as a JSON file, for every server or one      |
| `!mydata delete <number or server ID>`         | Shows what deleting removes and what it keeps               |
| `!mydata delete <number or server ID> confirm` | Deletes it                                                  |
| `!mydata help`                                 | Shows the syntax                                            |

These commands never take `--server`. In a server, `!mydata` only answers that it works in a direct message

## Limits

- One export file reads up to 5,000 records. When more is left, the answer names the next command, such as `!mydata export next`, and every numbered file belongs to the export
- A long deletion asks for the same command again until it is done
- A list, a preview and an unfinished export are forgotten after 15 minutes or a restart of the bot
- When the list says "or more", it reached its read limit and can miss a server. The export looks through every server
