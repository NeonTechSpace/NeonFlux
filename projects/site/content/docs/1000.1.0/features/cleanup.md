---
title: Cleanup
searchTitle: Delete old messages automatically on Fluxer
description: Automatically delete unpinned member messages older than a configured age in selected Fluxer channels using per-channel cleanup policies and limits
---

Cleanup deletes messages once they reach an age, in the channels staff pick. It suits a channel where nothing old matters, such as quick questions. It starts off

## Set it up

### On the dashboard

1. Open **Protect**, **Cleanup** and turn on the switch at the top
2. Under **Add a channel**, choose the **Channel** and an age under **Delete messages older than**, and select **Add channel**
3. Open the channel in the list, tick the box and select **Start cleaning**. Older messages go within about 15 minutes, for good

### In chat

1. Send `!cleanup configure #questions 7d`
2. Send `!cleanup preview #questions`. It says how many messages would go and deletes nothing
3. Send `!cleanup module on`
4. Send `!cleanup enable #questions confirm`. Older messages start to go, for good

## Example

```text
Mod:   !cleanup configure #questions 7d
Mod:   !cleanup preview #questions
Mod:   !cleanup exclude #questions author add @Helper
Mod:   !cleanup module on
Mod:   !cleanup enable #questions
Bot:   Turning cleanup on may delete existing messages older than the set age. ...
Mod:   !cleanup enable #questions confirm
```

After the confirm, messages in `#questions` older than seven days start to go, except Helper's

## What stays

Pin a message to keep it. These stay too:

- Messages by bots and webhooks, so an automatic feed is never cleaned, and system messages such as joins
- Messages by people on the exclusion list, and single excluded messages. `!cleanup exclude #questions author add @Helper` adds someone, and on the dashboard it is **Never delete from these people** in the channel
- Anything NeonFlux cannot fully identify

## How it works

- An age is one hour to 365 days, written like `60m`, `1h30m`, `30d` or `2w`
- A message that has just passed the age can wait up to about 15 minutes
- Active threads of the channel are cleaned too. An archived thread is left alone until a new message makes it active again
- A message pinned a moment before a pass can still be deleted, and one that is unpinned later goes within a day
- When NeonFlux cannot clean a channel, it tries again after a minute and then less often, up to every 30 minutes. **Run**, **History**, **Problems** says what is missing
- When a channel was deleted or hidden from NeonFlux, its cleanup turns off and NeonFlux posts one note in the server
- A deletion Fluxer did not confirm is never tried again. It shows in **Run**, **History**, **Problems** on the dashboard for a week, so staff can check the message
- Cleanup keeps only IDs, authors, times and outcomes for 30 days, never the text or attachments

NeonFlux needs View channel, Read message history and Manage messages in the channel

## Commands

The server owner and Administrators can use these. On the dashboard, Manage community is enough, except to remove a channel from the list. A thread, forum post or voice channel does not work as the place to send them

| Command                                                              | What it does                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| `!cleanup configure #channel <age>`                                  | Adds a channel, or changes its age                     |
| `!cleanup preview #channel`                                          | Checks up to 50 older messages without deleting        |
| `!cleanup enable #channel [confirm]`                                 | Starts deleting there. Asks first without `confirm`    |
| `!cleanup disable #channel`                                          | Stops deleting there and keeps the settings            |
| `!cleanup module on\|off`                                            | Turns cleanup on or off for the server                 |
| `!cleanup list [next]`                                               | Lists the channels                                     |
| `!cleanup show #channel`                                             | Shows a channel's settings                             |
| `!cleanup status [#channel]`                                         | Shows whether cleanup is on, or one channel's last run |
| `!cleanup status #channel messages [next]`                           | Lists messages it handled, newest first                |
| `!cleanup exclude #channel author\|message add\|remove <id> [id...]` | Keeps these authors' messages, or these messages       |
| `!cleanup delete #channel [confirm]`                                 | Removes a channel that is turned off, with its history |

## Limits

- Only text and announcement channels, up to 500. Turning a channel off keeps its place, and removing it frees it
- Up to 8,192 excluded authors and 8,192 excluded messages per channel, and 20,000 across a server
- Cleanup pauses at DEFCON 1
