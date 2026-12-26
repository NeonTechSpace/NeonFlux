---
title: Jail
searchTitle: Jail members on Fluxer
description: Isolate a Fluxer member into a single jail channel by storing and replacing their roles, then restore those exact roles on timed or manual release
---

A jailed member sees one channel and nothing else until staff release them. Then they get back exactly the roles they had. Jail is off until it is set up

## Set it up

### On the dashboard

1. Give NeonFlux Manage roles and Manage channels in the server's settings, and move its role above the roles members hold
2. Open **Protect**, **Raid protection**, **Jail** and select **Set up jail**. NeonFlux makes a role and a channel and closes every other channel to that role
3. Open **Protect**, **Moderation** and turn on the first switch under **Staff**, if it is off
4. Send `!jail @Alex 1d Posting scam links` in chat. Members are jailed and released only there

### In chat

1. Give NeonFlux Manage roles and Manage channels in the server's settings, and move its role above the roles members hold
2. Send `!jail setup`. NeonFlux makes a role and a channel and closes every other channel to that role
3. Send `!mod module on` if [moderation](./moderation.md) is off
4. Send `!jail @Alex 1d Posting scam links`. `!unjail @Alex` releases the member earlier

## Example

```text
Sam: !jail @Alex 1d Posting scam links
NeonFlux: Case #21: Jail of @Alex for 1 day succeeded. Member notified by DM

Alex (in #jail): Sorry, my account was hacked
Sam: !unjail @Alex Account is safe again
NeonFlux: Case #22: Unjail of @Alex succeeded. Member notified by DM
```

## Who may jail

The server owner, Administrators, and the `moderation` [staff area](./moderation.md#who-may-do-what) with Manage roles or the [jail right](./staff-rights.md). Setting it up needs the owner or an Administrator

NeonFlux refuses the owner, Administrators, itself, anyone ranked at or above the sender, and members who hold a role above NeonFlux. A moderator must also rank above the stored roles to release a member or change the length

## While jailed

- The jail holds when the member leaves. Someone who rejoins goes straight back to the jail role
- Everything in NeonFlux that gives roles skips them, such as autorole, role panels, the role picker and level rewards. A role someone adds by hand is taken away again
- Only `!help`, `!ping`, `!appeal`, `!mydata` and `!ticket` work, and `!ticket` opens only a private kind of ticket
- On the website they cannot post or change a showcase, change their profile or control a voice room. They can still delete their own showcase

## When a member still sees a channel

`!jail status` lists the channels NeonFlux could not close. After fixing what stopped it, `!jail setup` again closes only what is missing. On the dashboard, that is **Close the channels again** under **Closed channels**

Some things a jail cannot close:

- A member's own permission on a channel, set by hand or by a voice room they hid or locked before the jail, until the room goes
- A public ticket already open, until staff run `!ticket close <number>`
- A looking for group room they belong to, until the room goes
- A new channel, for its first 15 seconds. One created while the bot was down stays open until the next start
- A server they rejoin while the bot is down, until they change or rejoin again

## Use an own role or channel

`!jail setup #channel` uses a channel the server already has, and `!jail role @role` a role. The role must rank below NeonFlux, carry no permissions and not be a staff role. It cannot change while someone is jailed. After a change of the channel, NeonFlux closes the earlier one to the jail role

## How it works

- A jail is a moderation action like the others: It opens a case, reaches the staff log, sends a DM and can be appealed
- A length is optional and uses the same units as a timeout, from a minute to a year. When it ends, NeonFlux releases the member
- Jailing someone again changes only the length and the reason, never the stored roles. Without a length the jail has no end from then on, and the reply says so
- A role deleted meanwhile, or now ranked above NeonFlux, does not come back, and the reply names it
- With Move members, a jail also disconnects the member from voice. Without it they stay until they leave
- Turning jail off stops new jails only. Members already jailed stay held
- If NeonFlux cannot tell whether a jail or release went through, it never repeats it. `!mod recover <case>` reads the member and settles it

NeonFlux closes the channels the everyone role can view, since a jailed member holds nothing that opens the others. The jail channel opens to the jail role, NeonFlux and the `moderation` staff roles

## Commands

| Command                           | What it does                                                            |
| --------------------------------- | ----------------------------------------------------------------------- |
| `!jail @member [length] [reason]` | Jails a member. As a reply with a length or reason, it takes the author |
| `!unjail @member [reason]`        | Releases a member                                                       |
| `!jail list [next]`               | Shows who is jailed, in a staff channel or by DM                        |
| `!jail status`                    | Shows setup progress and the channels it could not close                |
| `!jail setup [#channel]`          | Makes the role and channel, and closes the other channels               |
| `!jail role @role`                | Uses a role the server already has                                      |
| `!jail channel #channel`          | Uses a channel the server already has                                   |
| `!jail module on\|off`            | Turns new jails on or off                                               |

## Limits

- A server can hold 1,000 jailed members at once
- A role removed from the `moderation` staff area keeps its access to the jail channel until someone removes it
- A backup restore can open a channel to the jail role. NeonFlux closes it again
- Deleting the jail role leaves its permissions on each channel, where they do nothing
- Tested against Fluxer: Setup on real channels. On a real member: Jail, unjail and a timed release with the exact roles back, and a role added during a jail being taken away. A test script sent the commands
- Not tested against Fluxer yet: A person typing the commands, and a jailed member who is really in voice
