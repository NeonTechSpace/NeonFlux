---
title: Messages
searchTitle: Scheduled messages and embeds on Fluxer
description: Draft plain text and embed announcements as saved templates, publish and edit them as the bot, and schedule one-time or repeating Fluxer channel posts
---

Staff write a message and NeonFlux posts it: now, on a date, or every week. It can be plain text or an embed, which is a card with a title, a color and pictures. Sending needs no switch. Scheduled messages start off

## Set it up

### On the dashboard

1. Open **Talk**, **Messages**, **Send**
2. Choose the **Channel**, write the message and select **Send message**. Its status appears under **Sent lately**

### In chat

1. Send `!publish create news`. This starts a message named `news` that only staff see
2. Send `!publish set news content "Movie night starts at 8"`
3. Send `!publish preview news` to see it in a staff channel
4. Send `!publish send news #announcements`. The reply has the number of the post

This needs the server owner or an Administrator

## Example

```text
Sam: !publish create news
Sam: !publish set news title "New release"
Sam: !publish set news content "Release notes are out"
Sam: !publish send news #announcements
NeonFlux: Posts the message in #announcements and replies with its post number

(a day later)
Sam: !publish set news content "Release notes are out, with a fix for sign-in"
Sam: !publish edit 1 news
```

## Save a message for later

A saved message can be sent as often as needed, and other features can use it

- **On the dashboard:** Open **Talk**, **Messages**, **Saved** and select **New message**. Open a saved message and **Send it now** to post it
- **In chat:** Every message started with `!publish create` is saved

There are two kinds. **Where it can be used** on the dashboard chooses between them:

| On the dashboard                                     | In chat  | Made with                         | Can be used in                                                                                         |
| ---------------------------------------------------- | -------- | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Everywhere, also in greetings, tickets and birthdays | Template | `!publish template create <name>` | Sending, schedules, [greetings](./welcome.md), [tickets](./tickets.md) and [birthdays](./birthdays.md) |
| Only for sending and scheduling                      | Draft    | `!publish create <name>`          | Sending and schedules                                                                                  |

Greetings, tickets and birthdays always use the latest version of a template. `!publish template clone welcome news draft` makes a draft from one

## Send on a date or every week

### On the dashboard

1. Save the message first, as above
2. Open **Talk**, **Messages**, **Scheduled** and select **Schedule a message**
3. Choose the **Message**, the **Channel**, **When** and **How often**
4. Select **Create schedule**. It is on

### In chat

1. Save the message first, such as `news`
2. Send `!publish schedule create weekly draft news #announcements 2030-11-01T18:00 Europe/Berlin weekly 1`, with the date, time and time zone it should start at
3. Send `!publish schedule module on`
4. Send `!publish schedule enable weekly`. A schedule made in chat waits until this command

`weekly 1` is every week and `daily 2` every second day. Nothing after it means no end, `3` means three posts, and `until 2030-12-31` includes that day. Without a repeat, the message goes out once

## Change a message that was sent

- **On the dashboard:** Open **Change or forget a message already sent** in **Talk**, **Messages**, **Saved**, and replace it with a saved message
- **In chat:** Change the saved message, then send `!publish edit 1 news` with the number of the post. `!publish posts` lists the numbers

NeonFlux first checks that the message still says what it last sent. Forgetting a post only means NeonFlux stops following it. The message stays, and so it does when its saved message is deleted

## How it works

- Mentions in these messages notify nobody
- NeonFlux never sends a message twice when it cannot tell whether the first one arrived. `!publish reconcile` checks a message it knows, and `!publish resolve` records what somebody saw in the channel
- A schedule keeps its own copy of the message. An edit of the saved message reaches it only after `!publish schedule update weekly content draft news`, or after the message is chosen again on the dashboard
- A schedule never catches up on dates it missed while it was off
- A message that comes due while NeonFlux is offline goes out late, until midnight of that day in the schedule's time zone
- A message that waits because NeonFlux cannot post in its channel shows in **Run**, **History**, **Problems** on the dashboard, and for a week after that day when it was never sent
- When clocks change, a time that does not exist is skipped. A time that comes twice is skipped too, unless `earlier` or `later` after the time zone chooses one of the two

## Commands

| Command                                                                       | What it does                                                                                               |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `!publish create <name>`                                                      | Starts a draft                                                                                             |
| `!publish set <name> content\|title\|description <text>`                      | Writes it, with its line breaks. Quotes are not needed                                                     |
| `!publish preview <name>`                                                     | Shows it in the current channel                                                                            |
| `!publish send <name> #channel`                                               | Posts it                                                                                                   |
| `!publish edit <post-number> <name>`                                          | Replaces a sent post with a draft                                                                          |
| `!publish list [next]`, `!publish posts [next]`                               | Lists the drafts, or the sent posts with their numbers                                                     |
| `!publish show\|delete <name>`                                                | Shows or deletes a draft                                                                                   |
| `!publish clone <name> <new-name>`                                            | Copies a draft                                                                                             |
| `!publish template create\|show\|set\|preview\|send\|clone\|delete\|list ...` | The same commands for templates                                                                            |
| `!publish template clone <name> <new-name> draft`                             | Makes a draft from a template                                                                              |
| `!publish set <name> color #RRGGBB`                                           | Sets the color of the embed                                                                                |
| `!publish set <name> url <link>`, `!publish set <name> timestamp <time>`      | Sets the link of the title, or the date in the footer, such as `2030-01-31T18:00:00Z`                      |
| `!publish set <name> author "name" ["URL"\|none] ["icon URL"\|none]`          | Sets the author line                                                                                       |
| `!publish set <name> footer "text" ["icon URL"]`                              | Sets the footer                                                                                            |
| `!publish set <name> image\|thumbnail "URL" ["description"]`                  | Sets a picture from a web address                                                                          |
| `!publish field <name> add "name" "value" [on\|off]`                          | Adds a field. `on` puts it beside the next one                                                             |
| `!publish field <name> set <1-25> "name" "value" [on\|off]`                   | Changes a field                                                                                            |
| `!publish field <name> remove <1-25>`                                         | Removes a field                                                                                            |
| `!publish clear <name> content\|embed\|fields\|<part>`                        | Clears the text, the embed or a part of it, such as `title` or `image`                                     |
| `!publish status <post-number>`                                               | Shows one post                                                                                             |
| `!publish reconcile <post-number>`                                            | Checks a post that was not confirmed                                                                       |
| `!publish resolve <post-number> sent <message-id>`                            | Records that the message is in the channel. `!publish resolve <post-number> failed` records that it is not |
| `!publish forget <post-number>`                                               | Stops following a post                                                                                     |

For scheduled messages:

| Command                                                                                                                                                                       | What it does                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `!publish schedule create <name> draft\|template <source> #channel <YYYY-MM-DDTHH:mm> <zone> [earlier\|later] [daily\|weekly <every> [<posts>\|until <YYYY-MM-DD>\|ongoing]]` | Plans a message, once or on a repeat                       |
| `!publish schedule enable\|disable <name>`                                                                                                                                    | Starts or pauses a schedule                                |
| `!publish schedule cancel <name>`                                                                                                                                             | Ends a schedule for good                                   |
| `!publish schedule list [next]`                                                                                                                                               | Lists the schedules                                        |
| `!publish schedule show\|preview <name>`                                                                                                                                      | Shows a schedule, or the message it sends                  |
| `!publish schedule dates <name> [next]`                                                                                                                                       | Lists the upcoming dates                                   |
| `!publish schedule update <name> content draft\|template <source>`                                                                                                            | Replaces the message                                       |
| `!publish schedule update <name> time <YYYY-MM-DDTHH:mm> <zone> [earlier\|later] [repeat]`                                                                                    | Changes the time. The repeat is written as in `create`     |
| `!publish schedule update <name> destination #channel`                                                                                                                        | Changes the channel                                        |
| `!publish schedule status [<name> [next]]`                                                                                                                                    | Shows whether scheduling is on, or the past posts of one   |
| `!publish schedule reconcile <name> <post-number>`                                                                                                                            | Checks a post that was not confirmed                       |
| `!publish schedule forget <name> [date-number ...] [confirm]`                                                                                                                 | Removes finished dates from the history. The messages stay |
| `!publish schedule module on\|off`                                                                                                                                            | Turns scheduled messages on or off for the server          |

In chat, these commands need the server owner or an Administrator. On the dashboard, Manage community is enough, except to change, check or forget a message that was sent and to forget a schedule

## Limits

- NeonFlux needs View channel and Send messages in the channel, and Embed links for an embed
- A message has up to 2,000 characters of text and one embed. The embed has up to 25 fields and 6,000 characters
- Links and pictures need an address that starts with `http://` or `https://`. NeonFlux uploads no files, so a picture has to be online already
- Names have up to 32 lowercase letters, digits, `-` and `_`
- Up to 50 schedules that still have a date ahead. A cancelled one cannot be started again
- Scheduled messages go out only at [DEFCON](./moderation.md) 3. One that comes due below that waits until midnight of its day
- At DEFCON 2, Administrators can still publish in chat. At 1, they can only look at posts and schedules, check them, and pause or cancel a schedule
- The history of sent posts is kept for 180 days
