---
title: Events
searchTitle: Plan server events on Fluxer
description: Schedule Fluxer server events with drafts, repeating dates, seat limits, waitlists and reminders while members RSVP by card reaction or chat command
---

An event is a card with a title and a date that members answer with a reaction: ✅ going, ❔ maybe or ❌ not going. NeonFlux reminds everyone before it starts, keeps a waitlist when seats run out and can repeat the event every week. Events start off

## Set it up

### On the dashboard

1. Open **Play**, **Events** and turn on the switch at the top
2. Fill in **What**, **When**, how long and how often it happens, and **Where** the card goes. Select **Create event**. Only staff see it so far
3. Open the event in the list and select the button that starts with **Post in**. The card appears in the channel

### In chat

1. Send `!event create study #study-hall "Study group"`. `study` is the short name for the other commands
2. Send `!event time study 2030-11-01T18:00 Europe/Berlin 60`, with the date, time, time zone and the length in minutes
3. Send `!event module on`
4. Send `!event publish study`. The card appears in the channel

All four need the server owner or an Administrator

## Example

```text
Sam: !event create study #study-hall "Study group" "Bring questions"
Sam: !event time study 2030-11-01T18:00 Europe/Berlin 60
Sam: !event repeat study weekly 1 4
Sam: !event module on
Sam: !event publish study

#study-hall: A card with the title, the date and the reactions ✅, ❔ and ❌
Rin reacts with ✅
Alex: !event rsvp study maybe
```

## Answer an event

- A reaction on the card answers for the next date that has not started. Another reaction replaces it, and taking the last one away removes the answer
- `!event rsvp study going` does the same in the event's channel. With the number of a date, as in `!event rsvp study 12 going`, it answers for that date. `!event dates study` shows the numbers
- An answer given with a command stays until the member changes it with a command or a new reaction
- Reactions also work in a channel where members can read but not write
- A reaction changed while NeonFlux is offline counts once it is back. Someone holding two of them has to choose again
- When a reaction is refused, a note under the card says why and goes after 15 seconds
- Every member sees the dates in their own time

Answers close when a date starts or the event is cancelled. Members who leave the server lose their seat

## Seats and waitlist

`!event capacity study 10` limits the seats, which only **going** takes. Further members get a place on the waitlist and move up when a seat frees, if they are still in the server. NeonFlux tells them by DM when a reaction puts them on the waitlist and when they get a seat. `!event mine` shows a member whether they are still waiting. On the dashboard, that is **Room for** under **Seats and reminders** in the event

## Reminders

NeonFlux reminds a day and an hour before the start. `!event reminders study 60 15` changes that to 60 and 15 minutes, and `!event reminders study off` turns them off. An event can have up to 20. A reminder mentions the members who have a seat, up to 50. `!event mentions off` stops that for the whole server. On the dashboard, that is **Reminders mention the members who are going**

A reminder that is more than five minutes late is not sent

## Repeat an event

`!event repeat study weekly 1` repeats it every week, and `daily 2` every second day. Without an end it goes on until it is cancelled. `4` at the end means four dates, and `until 2030-12-31` includes that day

When a date starts, the card moves on to the next one. NeonFlux takes the members' reactions off, since they answered the date before, and everyone can answer again. The earlier answers stay

A date whose time does not exist, because the clocks change, is left out. For a time that comes twice, the word at the end of `!event time` decides: `earlier`, `later`, or `reject`, which leaves that date out and is used without a word

## Change or cancel an event

- `!event time study 2030-11-01T19:00 Europe/Berlin 60` changes the time of the dates that have not started
- `!event move study 12 2030-11-08T20:00` moves only date 12. Its answers stay
- `!event title study "Study night"` changes the text
- `!event cancel study` ends the event. The card stays in the channel and says so
- `!event publish study` posts the card again after its message was deleted. The answers and dates stay

After a new time or a cancellation, everyone who answered going or maybe gets one DM about it

## Discuss an event

`!event threads on` gives every event posted from then on a thread for talking about it, which closes when the event is over. The event commands work there too. On the dashboard, that is **Open a thread for every new event**. This starts off

The channel can also be a forum or media channel. The card is then a post of its own, reminders appear in it, and the commands work in any post there

## Commands

Members use the first six. The others need the owner or an Administrator

| Command                                                                             | What it does                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `!event list [past] [next]`                                                         | Lists this channel's events by their next date, or past ones  |
| `!event show <name>`                                                                | Shows one event                                               |
| `!event dates <name> [next]`                                                        | Lists the dates and their numbers                             |
| `!event rsvp <name> [date] going\|maybe\|not-going\|none`                           | Answers for the next date, or for one by its number           |
| `!event mine`                                                                       | Lists the member's own answers in this channel                |
| `!event attendees <name> <date> [next]`                                             | Lists who comes to a date, and the waitlist                   |
| `!event create <name> #channel "title" ["description"]`                             | Creates an event that only staff see                          |
| `!event time <name> <YYYY-MM-DDTHH:mm> <zone> <minutes> [reject\|earlier\|later]`   | Sets the first date and the length                            |
| `!event publish <name>`                                                             | Posts the card, or posts a deleted one again                  |
| `!event cancel <name>`                                                              | Cancels the event                                             |
| `!event repeat <name> daily\|weekly <every> [<dates>\|until <YYYY-MM-DD>\|ongoing]` | Repeats the event. `!event repeat <name> off` ends that       |
| `!event move <name> <date> <YYYY-MM-DDTHH:mm> [reject\|earlier\|later]`             | Moves one date                                                |
| `!event title <name> "title" ["description"]`                                       | Changes the text                                              |
| `!event destination <name> #channel`                                                | Changes the channel before the event is posted                |
| `!event capacity <name> <seats>\|off`                                               | Limits the seats                                              |
| `!event reminders <name> <minutes...>\|off`                                         | Sets the reminders, in minutes before the start               |
| `!event template <name> <template>\|off`                                            | Builds the card on a [saved message](./messages.md)           |
| `!event threads on\|off`                                                            | Opens a thread for events posted from now on                  |
| `!event mentions on\|off`                                                           | Chooses whether reminders mention who is going                |
| `!event module on\|off`                                                             | Turns events on or off                                        |
| `!event status [<name> [next]]`                                                     | Shows whether events are on, or the card and reminders of one |
| `!event reconcile <name> [post-number]`                                             | Checks a card or reminder that was not confirmed              |
| `!event forget <name> [confirm]`                                                    | Deletes the data of an ended event                            |

The owner and Administrators can use `show` and `dates` in any channel, everyone else only in the event's own

On the dashboard, Manage community is enough, except to move a single date or delete an ended event

## Limits

- Up to 50 events that are not over or cancelled
- Names have up to 32 lowercase letters, digits, `-` and `_`. A title has up to 256 characters and a description up to 1,000
- Seats cannot go below the members who are going to a date already
- Reminders of a repeating event reach at most 179 days ahead, and less when it repeats more often than weekly, such as 25 days for a daily one
- NeonFlux needs View channel, Send messages, Embed links and Read message history in the channel. Add reactions lets it put the reactions on the card, and Manage messages lets it remove a member's old one and clear the card for the next date. Threads need Create public threads
- While [DEFCON](./moderation.md) is below 3 or events are off, cards and reminders wait and members cannot answer
- NeonFlux never repeats a card, reminder or DM whose sending was not confirmed
- Answers are deleted 30 days after a date and the rest of an ended event after 180 days
- The commands work only in the server, not in a DM
