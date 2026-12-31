---
title: Voice rooms
searchTitle: Set up temporary voice channels on Fluxer
description: Create temporary voice rooms when Fluxer members join a generator channel, with rename, lock, hide, limit and region controls and automatic cleanup
---

A member joins one voice channel, such as **Join to create**, and gets a room of their own there and then. They can name it, lock it or hide it, and it disappears when everyone has left. There are none until a channel that opens rooms is added

## Set it up

### On the dashboard

1. Open **Play**, **Voice rooms**
2. Select **Create** in the form for new voice rooms. A voice channel named **Join to create** appears in the server
3. Join it to get the first room

### In chat

1. Send `!voice generator add Join to create`. A voice channel of that name appears in the server
2. Join it to get the first room

In chat, this needs the server owner, an Administrator or a [moderation staff role](./moderation.md) with Manage channels. On the dashboard, Manage community is enough

## Example

```text
Sam: !voice generator add Join to create

Rin joins Join to create and is moved into Rin's room
Rin: !voice rename Study hall
Rin: !voice hide
Rin: !voice allow @Sam
```

The room is now named Study hall, and only Rin and Sam see it

## Control a room

The owner can use reactions, commands or a web page. All three do the same

**Reactions:** Every new room has a card in its own chat

| Reaction | What it does                            | Who                |
| -------- | --------------------------------------- | ------------------ |
| 🔒       | Locks the room, or unlocks it           | Owner, staff       |
| 🙈       | Hides the room, or shows it again       | Owner, staff       |
| 🔼       | Makes room for one more                 | Owner, staff       |
| 🔽       | Makes room for one less                 | Owner, staff       |
| 👑       | Takes over the room once its owner left | Anyone in the room |

When a reaction is refused, a note under the card says why and goes after 15 seconds

**Commands:** `!voice rename Study hall`, `!voice limit 5`, `!voice lock`, `!voice hide`, `!voice allow @Sam` and the others [below](#commands)

**Web page:** Members sign in on the dashboard and open **Your voice room**. Staff who manage the server find it in the menu behind their picture

## Lock or hide a room

- **Locked:** Nobody new can join. Members who were inside, and those let in with `!voice allow`, can still come back
- **Hidden:** Nobody sees the room except its owner and those let in with `!voice allow`

The two are separate. `!voice unlock` leaves a hidden room hidden, and `!voice show` leaves a locked room locked. `!voice block @member` keeps someone out, but does not remove a member who is already inside

## How new rooms look

- **Name:** `!voice generator set #join-to-create template "{owner}'s table"` turns Rin's rooms into Rin's table. `{owner}` is the member's name in the server
- **Size:** `!voice generator set #join-to-create limit 5` lets five people in
- **Place:** `!voice generator set #join-to-create category 123456789012345678` puts rooms in the channel category with that ID
- **Region:** `!voice generator set #join-to-create region auto` lets Fluxer choose the voice server. On the dashboard, **More options** lists the regions Fluxer offers
- **Card:** `!voice generator set #join-to-create panel off` leaves out the card

On the dashboard, open the channel in the list for the same settings. They reach rooms made from then on. A server can have several such channels with settings of their own, and `!voice generator attach #lounge` uses a voice channel that exists already

## How it works

- A room is deleted after it has been empty for 45 seconds, together with its chat. NeonFlux deletes only rooms it made. When Fluxer refuses, it tries again as long as the room stays empty
- A member owns one room at a time. Joining the channel again moves them back to it
- When the owner leaves, the room stays while somebody is inside. `!voice claim` takes it over, and `!voice transfer @member` hands it to someone in it
- The server owner and anyone with Administrator or Manage roles can claim the room they are in at any time, also while its owner is there
- Fluxer lets no bot move the server owner or members ranked at or above it. Their room is made all the same, and a link to it appears in the chat of the channel they joined
- Fluxer's app sometimes drops out of voice when a bot moves someone. Whoever that happens to gets the link as well, and joining the channel again moves them again
- If no room opens, `!setup voice` names the permission NeonFlux is missing
- Right after a restart, NeonFlux waits for the list of who is in a call. Claims then ask to try again in a minute, reactions on a card may do nothing, and an empty room lasts a little longer

## Commands

These act on the room the member owns:

| Command                                        | Who                | What it does                                                                   |
| ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------------ |
| `!voice rename <name>`                         | Owner, staff       | Renames the room                                                               |
| `!voice limit <0-99>`                          | Owner, staff       | Sets how many can join, 0 for no limit                                         |
| `!voice lock`, `!voice unlock`                 | Owner, staff       | Stops new members joining, or lets them in again                               |
| `!voice hide`, `!voice show`                   | Owner, staff       | Hides the room, or shows it again                                              |
| `!voice allow @member`, `!voice block @member` | Owner, staff       | Lets a member see and join, or keeps them out                                  |
| `!voice claim`                                 | Anyone in the room | Takes over the room when its owner is not in it. With Manage roles at any time |
| `!voice transfer @member`                      | Owner, staff       | Gives the room to a member who is in it                                        |
| `!voice region <region-ID\|auto>`              | Owner, staff       | Chooses the voice server                                                       |
| `!voice panel`                                 | Owner, staff       | Posts the card again                                                           |

Staff put the room after the word, as in `!voice limit #room 5`. `claim` and `transfer` take no room, so staff without a room of their own use `transfer` while they are inside the one they mean

For channels that open rooms, which the commands call generators:

| Command                                                        | Who   | What it does                           |
| -------------------------------------------------------------- | ----- | -------------------------------------- |
| `!voice generator add <name> [category-ID\|none]`              | Staff | Makes a voice channel that opens rooms |
| `!voice generator attach #voice-channel [category-ID\|none]`   | Staff | Uses a voice channel that exists       |
| `!voice generator list`                                        | Staff | Shows them and the rooms in use        |
| `!voice generator set #generator name <name>`                  | Staff | Renames the channel                    |
| `!voice generator set #generator template "text"`              | Staff | Sets the name of new rooms             |
| `!voice generator set #generator limit <1-99\|none>`           | Staff | Sets the size of new rooms             |
| `!voice generator set #generator category <category-ID\|none>` | Staff | Sets where new rooms go                |
| `!voice generator set #generator region <region-ID\|auto>`     | Staff | Sets the voice server of new rooms     |
| `!voice generator set #generator panel on\|off`                | Staff | Chooses whether new rooms get a card   |
| `!voice generator remove #generator`                           | Staff | Stops opening rooms. The channel stays |

Staff are the server owner, Administrators and members who have both a moderation staff role and Manage channels

## Limits

- Up to 10 channels that open rooms and 50 rooms at once. When all are taken, a note appears in the chat of the channel for a minute
- Fluxer lets nobody move the owner of a server. They get a note with the way to their room instead, which goes once they are there or after a minute
- Names have up to 100 characters
- Region IDs are Fluxer's own. A wrong one is refused, and the reply for a room-opening channel lists the right ones
- The owner of a room and NeonFlux cannot be blocked
- A role that is allowed to connect in the room's own permissions, for example through its category, can join a locked room
- While [DEFCON](./moderation.md) is below 3, members cannot control rooms
- A fault in Fluxer's voice servers can make a full room look empty, and NeonFlux could then delete it

| NeonFlux needs                                            | For                                           |
| --------------------------------------------------------- | --------------------------------------------- |
| View channel and Connect                                  | Seeing the rooms and who is in them           |
| Manage channels                                           | Making, renaming, resizing and deleting rooms |
| Move members                                              | Moving members into their rooms               |
| Manage roles                                              | Lock, hide, allow and block                   |
| Set voice region                                          | A fixed voice server                          |
| Send messages, Add reactions and Manage messages in rooms | The card                                      |
