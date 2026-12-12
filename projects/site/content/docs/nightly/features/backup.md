---
title: Backup
description: Save a Fluxer server's NeonFlux configuration to an encrypted backup file, preview and restore it later, or export readable settings data as owner
---

## Choose the right file

- **Member records** · Send [`!mydata export`](./your-data.md) in a DM for personal data. It never uses `--server`
- **Readable server records** · The owner uses **Server export** or `!export` for JSON. Treat the download as private. It cannot be restored as a backup
- **Reusable settings** · Open **Settings templates** on the dashboard to map roles and channels, preview changes and have the destination owner apply them
- **Encrypted restore** · The owner uses `!backup` for settings, XP or channel structure. The bot operator keeps the encryption key
- **Installation recovery** · The operator saves the database, files and configuration separately and [rehearses a restore](../self-hosting/keeping-it-running.md#restore-drill)

## How it works

### Backup and restore

An encrypted backup holds up to three categories:

| Category    | What it holds                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `config`    | Settings of NeonFlux's features, such as moderation, automod, roles, tickets, leveling, events and logs |
| `xp`        | Current-season leveling XP of every member who has some                                                 |
| `structure` | Categories and text, announcement, voice, forum and media channels, with their permissions              |

Restoring is a two-step process, and nothing changes until the last step

1. **Preview** checks the backup against the server as it is now and makes a plan. Each item is a create, update, delete, identical or blocked, with a reason
2. **Confirm** runs the whole plan in the background, and the bot posts the outcome in the DM

A plan stays open for a day. A newer preview replaces a plan nobody confirmed

A restore creates what is missing and updates what differs. It never recreates roles, moves members or lowers DEFCON. It deletes channels and categories only with `match`, which also deletes those the backup does not hold, and the preview warns before confirmation because that cannot be undone

A restore that is partly done is not rolled back. A step that finds the server changed since the preview ends as a conflict and does not overwrite it. The restore stops writing if the member is no longer the owner or the DM is no longer private

Some things are never in a backup, such as credentials, birthdays, votes, RSVPs, ticket text, moderation notes, audit history, the dashboard link, [jail](./jail.md) and [bot-only staff rights](./staff-rights.md). Posted ticket panels are not in it either, so post them again with `!ticket panel`

The dashboard shows the owner's latest preview as a list of changes, and the owner can confirm there. It never receives the archive or its key

### Server export

`!export` sends the server's NeonFlux data as readable JSON: Every feature's settings, leveling XP and levels, member showcases and profiles, and moderation cases with their corrections and appeals. Text the owner erased stays out. The export is separate from the backup, which only restores into NeonFlux

A file over about 4 MiB arrives as several numbered files, each complete. The owner can also download it from the dashboard

## Set it up

The short commands below assume single mode. In [multi mode](./first-steps.md#direct-messages), supply the ID immediately after the command name every time, including `!export --server 123456789012345678` and `!backup --server 123456789012345678 status`

1. Make sure the host has set `NEONFLUX_BACKUP_KEY`, as the [bot setup](../self-hosting/bot.md) describes. Without it, backup export, inspect and preview are off
2. Open a direct message with the bot as the server Owner
3. Send `!backup export config xp structure`, or name only the categories wanted
4. Save all parts privately outside Fluxer. Only the operator keeps the bot-wide key, offline and separate from the archives. Never request it in chat
5. To restore, attach every part of the backup to one message and send `!backup preview`
6. Read the plan, then send `!backup confirm`

If a key is missing, stop and contact the operator. A replacement key cannot decrypt existing archives. The operator must recover the original key from secure storage. Backups larger than 4 MiB are sent as numbered parts, each in its own DM message. Rename a copy such as `neonflux-backup-0123abcd-1of3 (1).nfb` before attaching it

In the dashboard, the **Backup restore** section shows the latest preview, and the **Server export** section offers the readable export as a download

## Example

In multi mode, replace the example ID with the source server for export and the intended destination for preview and confirmation. Verify the destination before confirming. In single mode, omit `--server` and the ID

```text
Owner:  !backup --server 123456789012345678 export config xp
Bot:    (sends neonflux-backup-0123abcd.nfb)

Owner:  (attaches the file) !backup --server 123456789012345678 preview
Bot:    (shows the plan, problems first, 10 items to a page)
Owner:  !backup --server 123456789012345678 confirm
Bot:    (posts the outcome in the DM when the restore ends)
```

## Commands

Send these in a direct message with the bot. In the server, they return only a private hint

| Command                              | What it does                                         |
| ------------------------------------ | ---------------------------------------------------- |
| `!backup export config xp structure` | Save the named categories to an encrypted file       |
| `!backup inspect`                    | Check an attached backup and show what it holds      |
| `!backup preview [next\|match]`      | Check what a restore would change, and make the plan |
| `!backup items [next]`               | List the plan's items with their reasons             |
| `!backup confirm`                    | Run the plan to the end                              |
| `!backup status`                     | Show the newest plan and how far it got              |
| `!backup reconcile`                  | Recheck created items with unknown results           |
| `!backup forget`                     | Drop a finished plan and keep what it created        |
| `!export`                            | Send the server's data as a readable JSON file       |

`!backup plan` does the same as `!backup preview`

## Limits

- Only the current server Owner can use these commands, in a verified direct message
- A backup holds at most 40 MiB, in at most 10 parts of 4 MiB
- A backup made by an older version of NeonFlux is refused and needs a new export
- A server has at most 10 restore plans that are not finished
- One restore runs at a time on a server
- A restore with no progress for 10 minutes stops, and `!backup confirm` continues it
- XP from a restore queues no reward roles, which follow at the member's next activity
- Threads and forum posts are not backed up
- A member who deleted their data with `!mydata delete` after the backup is left out of an XP restore
- Backups are encrypted with AES-256-GCM, and keys, links and file paths are never accepted in commands
