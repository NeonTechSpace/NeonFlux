---
title: Roles
searchTitle: Set up reaction roles on Fluxer
description: Roles from reactions, a website menu, new joins and timers, all with the bot keeping track of what it gave
---

Members pick roles by reacting to a message or on the website, new members get roles by themselves, and staff give roles that end after a while. For the role that comes with accepting the rules, see [Verification](./verification.md)

NeonFlux needs Manage roles, and its own role has to be above every role it gives. `!health permissions` names roles that are too high

## Reaction role panels

### On the dashboard

1. Open **Welcome**, **Roles**, **By reaction**. The form for the first message is already open
2. Choose an emoji and a role, and select **Add another role** for more
3. Choose the channel under **Post it in**, and write the message. **Write the roles into the message** lists them there
4. Give it a **Name**, which staff and the newcomer checklist show. Chat commands use a short form of it, such as `pick-a-color`
5. Select **Create and post**, and turn on the switch at the top if it is off

### In chat

1. Send `!roles post #roles "Pick a color" 🔵 @Blue 🟢 @Green`. The message is posted with a line for each role, and reactions give the roles from then on

`!roles post #roles exclusive "Pick a color" 🔵 @Blue 🟢 @Green` allows only one of them. The reply names the panel, here `pick-a-color`, and the commands that change it

## Example

```text
Sam: !roles post #roles exclusive "Pick a color" 🔵 @Blue 🟢 @Green
NeonFlux: Role panel pick-a-color is on

Jo reacts with 🔵 on the panel
Jo receives the Blue role
Jo takes 🔵 off and reacts with 🟢
Jo receives the Green role and loses Blue
```

## Role picker

### On the dashboard

1. Open **Welcome**, **Roles**, **Role picker**
2. Give the menu a **Name**, choose its **Roles** and whether members may take **Any of them** or **Only one**
3. Select **Create menu**, and turn on the switch at the top. Members open the server on the dashboard and pick there. Whoever manages the server finds **Choose your roles** in the menu behind their picture

Members read the name as it was typed, also with accents or emojis. Chat commands use a short form of it, which `!rolepicker menu list` shows

### In chat

1. Send `!rolepicker menu add colors single "Pick one color"`, or `multi` in place of `single` for several roles
2. Send `!rolepicker menu role add colors @Red @Blue`
3. Send `!rolepicker on`. Members send `!rolepicker` for the link and pick there

## Autorole

### On the dashboard

1. Open **Welcome**, **Roles**, **On joining**
2. Choose the **Roles for new members** and select **Save** in the bar at the bottom
3. Turn on the switch at the top. Everyone who joins from now on gets them

### In chat

1. Send `!autorole add @Newcomer`, or several roles at once
2. Send `!autorole on`. Everyone who joins from now on gets the role

People who were in the server before get it with `!autorole catchup`. NeonFlux then goes through everyone who lacks one of the roles, about one role a second, and picks up where it was after a restart. `!autorole catchup status` shows how many are left, and `!autorole catchup stop` ends it

## Roles for certain people

A reservation gives one person extra roles when they join or come back, also before they were ever a member. It takes their user ID, as in `!autorole reserve 123456789012345678 @Founder`. On the dashboard, that is **Extra roles when certain people join**. Autorole has to be on, and people who are already in get nothing

## Temporary roles

### On the dashboard

1. Open **Welcome**, **Roles**, **Temporary**
2. Choose the **Role**, find the **Member** by name and enter a length such as `7d`
3. Select **Grant the role**. It ends by itself

### In chat

1. Send `!temprole add @Mia @Winner 7d`. The role ends by itself after a week

`!temprole set` gives it a new end, counted from now, and `!temprole remove` ends it early. `!temprole default @Winner 7d` sets the length for when none is given, and `!temprole max @Winner 30d` the longest one

## Change a panel

- `!roles map <name> 🎮 @Arcade` adds a reaction, or changes the role of one. `!roles unmap <name> 🎮` removes it. The posted message keeps its text, so a new role is not listed there until the text changes, with `!publish edit` or on the dashboard
- `!roles requires <name> 🎮 @Member` gives a role only to members who hold another, and `!roles excludes` only to members who do not
- Allowing only one choice on a posted panel needs a new message, since members may already hold several roles. The old one goes on as before until then
- `!roles delete <name>` takes back the roles the panel gave, and then deletes the panel and its message. `!roles retire <name>` takes the roles back but keeps the panel, and links its message, which stays. Either goes on by itself until every role is done. On the dashboard, both are under **Take the roles back or delete**

A panel can also carry an embed, written as a [saved message](./messages.md):

1. Send `!publish create games` and `!publish set games title "Pick your games"`
2. Send `!roles create games toggle`, or `exclusive` in place of `toggle` for one choice
3. Send `!roles map games 🎮 @Arcade` for each emoji
4. Send `!roles publish games #roles games`, and `!roles on` if reaction roles are off

## How it works

- Taking a reaction off, or selecting a role in the picker again, gives the role back. Where only one role is allowed, a new choice takes the place of the old one
- The same role can be in a menu on the website and on a panel in chat. The latest choice counts, wherever it was made
- When someone clears the reactions of a panel, NeonFlux puts its own back and nobody loses a role
- A reaction made while NeonFlux was away gets its role once it is back, except on an emoji that more than 500 people picked
- Autorole leaves bots out until `!autorole humans off`, or until **Skip bots** is cleared on the dashboard. With [verification](./verification.md) set up, it waits until the member accepted the rules
- Giving and ending a temporary role needs Manage roles, and a rank above the role. A member who leaves and comes back before the end gets it back
- A reaction for a role the member may not have is taken back, and a note under the panel says why for 15 seconds. Taking it back needs Manage messages
- NeonFlux gives only roles with ordinary permissions, never a staff role, one that Fluxer manages or the everyone role, and it does not create roles
- When one of several roles was deleted or ranks above NeonFlux, members still get the others
- It takes a role away only if it gave it during the member's current stay and nothing else in NeonFlux still gives it
- In an exclusive panel or a menu with only one choice, a new choice replaces the old one only when NeonFlux gave the old one
- A member who is timed out, quarantined, [jailed](./jail.md) or has not accepted the rules gets no role, and nobody does while DEFCON is below 3. Autorole and temporary roles follow once that is over, and the others need another try
- A role that was deleted in Fluxer leaves the role picker, and `!health permissions` names it with the feature that still lists it
- When Fluxer refuses a role change, the member can try again once the cause is fixed. A change it does not confirm is never repeated. That role stays blocked for the member until an Administrator runs the matching `reconcile` command, also for someone who left, and `!recovery` names it

## Commands

Setup in chat needs the server owner or an Administrator, except for temporary roles. On the dashboard, Manage community is enough, except for taking back the roles of a panel or of autorole

| Command                                                        | What it does                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| `!roles post #channel [exclusive] "text" <emoji> @role ...`    | Creates a panel, posts it and turns it on                           |
| `!roles choose <name> <emoji>\|none`                           | Picks a role without reacting                                       |
| `!roles list [next]`, `!roles show <name>`                     | Lists panels or shows one                                           |
| `!roles map <name> <emoji> @role`                              | Adds a reaction and its role, or changes its role                   |
| `!roles unmap <name> <emoji>`                                  | Removes a reaction's role                                           |
| `!roles create <name> toggle\|exclusive`                       | Starts a panel without posting it                                   |
| `!roles publish <name> #channel <draft-name>`                  | Posts a panel with a saved draft, or posts it again                 |
| `!roles mode <name> toggle\|exclusive`                         | Allows any number of roles, or one                                  |
| `!roles requires\|excludes <name> <emoji> @roles...\|none`     | Requires or excludes roles for a choice                             |
| `!roles enable\|disable\|delete <name>`                        | Turns a panel on or off, or deletes it                              |
| `!roles retire <name>`, `!roles next <name>`                   | Takes back a panel's roles, or goes on if that stopped              |
| `!roles on\|off`, `!roles status`                              | Turns reaction roles on or off, or shows how the panels are doing   |
| `!roles history <name> [next]`                                 | Lists who got or lost a role of the panel, the newest first         |
| `!roles reactions <name>`                                      | Finishes updating the reactions of a changed panel                  |
| `!roles reconcile <name> [@user]`                              | Checks panel roles after an unconfirmed change                      |
| `!roles withdraw <name> [@user]`                               | Takes one member's panel roles and reactions back                   |
| `!rolepicker`, `!rolepicker on\|off`                           | Gives members the link to pick roles. Staff see it or turn it on    |
| `!rolepicker menu add <name> single\|multi ["description"]`    | Adds a menu                                                         |
| `!rolepicker menu role add\|remove <name> @roles...`           | Changes the roles in a menu                                         |
| `!rolepicker menu set <name> mode single\|multi`               | Allows one role or several                                          |
| `!rolepicker menu set <name> description "text"\|none`         | Changes the line above a menu                                       |
| `!rolepicker menu list [next]`, `!rolepicker menu show <name>` | Lists menus or shows one                                            |
| `!rolepicker menu remove <name>`                               | Removes a menu. Roles members chose stay                            |
| `!rolepicker access`                                           | Shows who may use the picker                                        |
| `!rolepicker access allow\|block role\|user <mentions or IDs>` | Lets someone in, or keeps them out. `unallow` and `unblock` undo it |
| `!rolepicker reconcile @user`                                  | Checks an unconfirmed picker change                                 |
| `!autorole add\|remove @roles...`, `!autorole list`            | Changes or lists the roles for new members                          |
| `!autorole on\|off`, `!autorole humans on\|off`                | Turns autorole on or off, or leaves bots out                        |
| `!autorole catchup [status\|stop]`                             | Gives the roles to members who are already in                       |
| `!autorole reserve <user-id> @roles...`                        | Reserves roles for a person                                         |
| `!autorole unreserve <user-id>`                                | Removes a reservation. Roles already given stay                     |
| `!autorole reservations [next]`                                | Lists reservations                                                  |
| `!autorole history [next]`                                     | Lists who got or lost an autorole role, the newest first            |
| `!autorole retire`, `!autorole next`                           | Takes back every autorole role once the lists are empty, or goes on |
| `!autorole reconcile @user`, `!autorole withdraw @user`        | Checks one member's autorole roles, or takes them back              |
| `!temprole add @member @role [duration]`                       | Gives a role for a while                                            |
| `!temprole set @member @role <duration>`                       | Gives it a new end, counted from now                                |
| `!temprole remove @member @role`                               | Ends it early and removes the role                                  |
| `!temprole list [@member] [next]`                              | Lists temporary roles, the first to end first                       |
| `!temprole default\|max @role <duration>\|none`                | Sets a role's usual or longest time. Needs Manage community         |

Two more commands for temporary roles:

| Command                       | Who      | What it does                                        |
| ----------------------------- | -------- | --------------------------------------------------- |
| `!temprole defaults [next]`   | Managers | Lists the usual and longest times                   |
| `!temprole reconcile @member` | Admins   | Checks a temporary role after an unconfirmed change |

## Limits

- A server can have up to 50 reaction role panels
- A panel holds up to 20 emojis, each with its own role, and a posted panel keeps at least one
- Posting a panel again makes a new message, and the earlier one stops giving roles. Members keep what they picked there, and give a role back by reacting for it on the new message and taking that off. Where only one role is allowed, a new pick replaces the old one
- Up to 100 role picker menus with 1,000 roles together, and a role belongs to one menu
- In the role picker, a block always wins over an allow. With nobody on the allow list, every member who is not blocked may use it
- Members can send 10 choices and 10 role checks a minute in each server
- Up to 200 people can have a reservation, with one to 20 roles each
- Fluxer allows 20 role changes per server every 10 seconds, so many autoroles take a while
- A temporary role lasts from 1 minute to 100 years, such as `30m`, `12h`, `7d`, `2w` or `1d12h`. A member holds one per role
- Only roles NeonFlux adds can become temporary, so one the member already holds cannot
- Role history is kept for 180 days. What NeonFlux keeps about the roles of someone who left is deleted 30 days later, unless they come back
