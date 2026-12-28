---
title: Backups
searchTitle: Back up a Fluxer server's bot settings
description: Save a Fluxer server's NeonFlux configuration to an encrypted backup file, preview and restore it later, or export readable settings data as owner
---

The server owner saves NeonFlux's settings, the members' XP and the channels to a file, and brings them back later. Restoring first shows what would change

## Set it up

1. As the server owner, send NeonFlux `!backup export` as a direct message
2. Save every file it sends back somewhere outside Fluxer

NeonFlux also says how many settings, members and channels the backup holds. Channels it cannot see are missing from it, and the answer says so. They are saved once NeonFlux has **View channel** there or **Administrator**

**Run**, **Backups** on the dashboard has the same command to copy. If NeonFlux says that backups are not configured, whoever runs the bot has to set `NEONFLUX_BACKUP_KEY`, as the [bot setup](../self-hosting/bot.md) describes

When the bot serves several servers, the commands name the server, as in `!backup --server 123456789012345678 export`. The dashboard shows them that way. See [multi mode](./first-steps.md#direct-messages)

## Example

```text
Owner:  !backup export config xp
Bot:    (sends neonflux-backup-0123abcd.nfb)

Owner:  (attaches the file) !backup preview
Bot:    (shows the plan, problems first, 10 items to a page)
Owner:  !backup confirm
Bot:    (posts the outcome in the DM when the restore ends)
```

## Restore a backup

### On the dashboard

1. Send NeonFlux `!backup preview` as a direct message, with every file of the backup attached to that one message
2. Open **Run**, **Backups**. It lists what would be added, changed and left out, and puts what needs a second look first
3. Select the button at the bottom, such as **Restore 12 changes**

### In chat

1. Send NeonFlux `!backup preview` as a direct message, with every file of the backup attached to that one message
2. Read the list it answers with. `!backup items next` shows more of it
3. Send `!backup confirm`. NeonFlux posts how it went when it is done

### What a restore changes

A restore creates what is missing and changes what differs. Settings that came later stay, and nothing is undone when a restore ends early. It also copies every switch, so it can turn features on

A role or channel that is gone is left out of a setting that works without it, and the list names it. A setting that would then apply to everyone is not restored

It never brings back roles, moves members or lowers DEFCON. It deletes channels only with `!backup preview match`, or **Also delete channels the backup does not have** on the dashboard. That removes the channels and categories the backup does not hold, with their messages, for good

To bring back a deleted channel, the NeonFlux role needs **Administrator** during the restore. Fluxer answers the same for a deleted channel and a hidden one, and only an Administrator sees every channel. Without it, the list blocks that channel and says what to do

## Choose the right file

| What it is for                             | How to get it                                                                                 | Can be restored |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------- |
| Going back to an earlier state             | `!backup export`, as above                                                                    | Yes             |
| Using the settings in another server       | [**Copy to a server**](#copy-settings-to-another-server)                                      | Yes             |
| Reading the server's data, or moving it on | [`!export`](#download-the-servers-data)                                                       | No              |
| A member's own data                        | [`!mydata export`](./your-data.md) in a DM                                                    | No              |
| A new start after the whole bot was lost   | [Restore drill](../self-hosting/keeping-it-running.md#restore-drill), by whoever runs the bot | Yes             |

## Copy settings to another server

1. In the first server, open **Run**, **Backups**, **Copy to a server** and select **Save a settings file**
2. In the other server, open the same page and select **Choose a settings file**
3. Match the roles and channels that have another name there, and select **See what changes**
4. As the owner of that server, tick **Replace the settings of this server** and select the button beside it, such as **Copy 40 settings**

Any manager can save a file and compare it, and only the owner of the other server can copy it in. The file holds settings alone, without the IDs of people, messages, bots and webhooks. Texts such as greetings stay in it, so it can still hold private words

A role or channel that the other server does not have can be matched with another one or left out. A setting that does not work without it is then not copied, and the list says so before anything changes. If a copy stops halfway, what it copied stays, and choosing the same file again copies the rest

## Download the server's data

`!export` sends the server's NeonFlux data as readable JSON: Every feature's settings, XP and levels, showcases and profiles, and moderation cases with their corrections and appeals. On the dashboard, open **Run**, **Backups**, **Download**, select **Collect my data** and then **Save the file**. Only the owner can do either

The file holds private moderation data, without text the owner erased, and belongs in a private place. A large one arrives by DM as several numbered files, each complete. NeonFlux says when it starts, and a second `!export` waits until the first is done. It cannot be restored

## What a backup holds

| Name        | What it holds                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `config`    | Settings of NeonFlux's features, such as moderation, automod, roles, tickets, leveling, events and logs |
| `xp`        | The current season's XP of every member who has some                                                    |
| `structure` | Categories and text, announcement, voice, stage, forum and media channels, with order and permissions   |

`!backup export config` saves only the settings. These are never in a backup:

- Passwords, keys and other credentials
- Birthdays, votes, event replies, ticket text, moderation cases and the audit log
- [Jail](./jail.md), [bot-only staff rights](./staff-rights.md), reminders, giveaways, link previews, the dashboard link and the member list order
- Posted messages. A role panel comes back unposted, and ticket panels are posted again with `!ticket panel`
- Threads and forum posts, and link channels

## How it works

- Each item of the list is created, updated, deleted, already the same or blocked, with a reason
- Settings and texts that name a deleted channel name the new one after the restore made it again
- Free games stores in the backup post the games that are free right now. The list says so before
- A list can be confirmed for a day. A newer one replaces it, unless it was confirmed already
- A step that finds the server changed since the preview leaves it alone and says so
- The restore stops when the member is no longer the owner, at DEFCON 1, or after 10 minutes without progress. `!backup confirm` goes on
- A step Fluxer did not confirm is never repeated. `!backup reconcile`, or **Check unconfirmed channels** on the dashboard, looks at it. For a new channel, the first check of a backup a day later does that by itself
- A member who deleted their data with `!mydata delete` after the backup is left out of the XP
- Restored XP gives no reward roles at once. They follow when the member is next active
- The dashboard never gets the file or its key, and shows the preview only to the owner

A backup can be opened only with the key it was made with, which whoever runs the bot keeps. A lost key cannot be replaced by a new one, and it is never asked for in chat. Keeping it apart from the backups protects both

## Commands

Only the server owner can use these, in a direct message with NeonFlux. In the server, they answer with a hint

| Command                              | What it does                                                 |
| ------------------------------------ | ------------------------------------------------------------ |
| `!backup export`                     | Saves everything to an encrypted file                        |
| `!backup export config xp structure` | Saves only the named parts                                   |
| `!backup preview`                    | Checks what restoring the attached files would change        |
| `!backup preview match`              | The same, and also deletes channels the backup does not hold |
| `!backup preview next`               | Shows the next page of the list                              |
| `!backup items [next]`               | Lists the items with their reasons                           |
| `!backup confirm`                    | Runs the list to the end                                     |
| `!backup status`                     | Shows the newest list and how far it got                     |
| `!backup inspect`                    | Checks the attached files and shows what they hold           |
| `!backup reconcile`                  | Looks at steps that were not confirmed                       |
| `!backup forget`                     | Drops a finished list and keeps what it created              |
| `!export`                            | Sends the server's data as a readable JSON file              |

`!backup plan` does the same as `!backup preview`

## Limits

- A backup holds at most 40 MiB, in at most 10 files of 4 MiB. Files are named like `neonflux-backup-0123abcd-1of3.nfb`, and a copy such as `neonflux-backup-0123abcd-1of3 (1).nfb` has to be renamed back first
- A backup made by an older version of NeonFlux is refused and has to be made again
- One restore runs at a time on a server, and at most 10 lists can wait
- A settings file for another server holds up to 1,000 items and 1.5 MiB. NeonFlux says what takes the most room when the settings are bigger
- Backups are encrypted with AES-256-GCM, and keys, links and file paths are never accepted in commands
