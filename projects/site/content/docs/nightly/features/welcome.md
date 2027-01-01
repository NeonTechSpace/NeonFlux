---
title: Welcome and goodbye
navTitle: Welcome
searchTitle: Set up welcome messages on Fluxer
description: Greets new members in a channel or by DM, says goodbye when they leave and can add a newcomer checklist
---

NeonFlux greets new members in a channel or by DM, and says goodbye when someone leaves. All three start off

## Set it up

### On the dashboard

1. Open **Welcome**, **Greetings**
2. Turn on **Welcome in a channel**. It opens with a text to start from and shows how it will look
3. Choose the channel and select **Save** in the bar at the bottom

**Welcome by direct message** and **Goodbye** on the same page work the same way

### In chat

1. Send `!welcome set #welcome Hi {user.mention}, welcome to {server.name}`. The welcome is on
2. Send `!welcome preview` in a staff channel to see it with the sender's own name

`!welcome dm set <text>` does the same by DM, and `!goodbye set #departures <text>` when a member leaves. Sending a command again changes the text, and `!welcome off` turns the welcome off

## Example

```text
Sam: !welcome set #welcome Hi {user.mention}, welcome to {server.name}
NeonFlux: Welcome greeting is on

Jo joins the server
#welcome: Hi @Jo, welcome to Pixel Camp
```

## Names in the text

These words in curly brackets are filled in for each member:

| Placeholder      | Fills in                                                   |
| ---------------- | ---------------------------------------------------------- |
| `{user.name}`    | The member's name as the server shows it                   |
| `{user.mention}` | A mention of the member, which notifies only that member   |
| `{server.name}`  | The server's name                                          |
| `{user.id}`      | The member's ID                                            |
| `{server.id}`    | The server's ID                                            |
| `{channel.id}`   | The greeting channel's ID. Works only in channel greetings |

A member or role the text mentions by itself is not notified at first. `!welcome mentions on`, or **Notify everyone the text mentions** on the dashboard, changes that for the channel welcome, and `!goodbye mentions on` for the goodbye. A mention of everyone never notifies

## Newcomer checklist

Up to five steps at the end of the welcome show new members where to start. Each step finishes by itself once the member did it. The greeting that carries the checklist must be on

### On the dashboard

1. Open **Welcome**, **Newcomer checklist**
2. Add the steps, choose the greeting that carries them under **Sent with**, and select **Save** in the bar at the bottom
3. Turn on the switch at the top. A step that is left out says why

### In chat

1. Add steps, such as `!onboarding add rules` and `!onboarding add link #introductions "Say hello and share a favorite game"`
2. Choose the greeting that carries it with `!onboarding delivery welcome` or `!onboarding delivery dm`
3. Turn it on with `!onboarding on`

`!onboarding role @Settled` gives a role to everyone who finishes

### Kinds of steps

| Step                   | How a member finishes it                                                    |
| ---------------------- | --------------------------------------------------------------------------- |
| `rules`                | Accepts the current rules, see [Verification](./verification.md)            |
| `panel <name>`         | Holds a role from that reaction role panel, see [Roles](./roles.md)         |
| `menu <name>`          | Holds a role from that role picker menu                                     |
| `link #channel "line"` | Needs no finishing. Points to a channel with a line of up to 100 characters |

A step whose panel, menu or rules are off is left out until they are back, and one whose channel was deleted for good. `!onboarding status` names that one, and says when the greeting that carries the checklist is off

## Greet after the rules

A welcome can wait until the member accepted the rules and holds the access role, see [Verification](./verification.md). On the dashboard, choose **After verification** instead of **On joining**. The checklist in it then leaves out the rules, since the member just accepted them. While nobody can verify yet, nobody gets such a greeting, and the page says why

In chat, the text comes from a [saved message](./messages.md), which may also hold an embed:

1. Write it with `!publish template create arrival` and `!publish template set arrival title "Welcome to {server.name}"`
2. Choose the message, the channel and the moment with `!welcome configure arrival #welcome verified`
3. Turn it on with `!welcome on` if it is still off. The reply says when nobody can accept the rules yet

## How it works

- Only people who join from now on are greeted, never bots or existing members
- NeonFlux greets a join only when it sees it within 15 minutes, so a long outage brings no late welcomes
- A greeting that waits for the verification goes out as soon as the member is let in, up to 30 days after they joined. It makes no difference who lets them in: the web check, staff on the dashboard or someone who gives them the role in Fluxer
- A goodbye cannot tell a member who left from one who was kicked or banned
- There is no greeting or goodbye while DEFCON is below 3, or for a member who is quarantined or [jailed](./jail.md). A new member who is timed out gets none either
- During a flood of joins, or for a new member the [join checks](./automod.md#when-someone-joins) flagged, no greeting goes out. DMs pause for about five minutes after a flood
- When NeonFlux may not post in the greeting's channel, or the channel was deleted, one note in the server names the fix. Greetings of the last 24 hours go out within an hour after it is fixed
- A greeting whose outcome Fluxer did not confirm is never sent again. One that cannot reach a member with closed direct messages counts as not sent, and `!recovery` leaves it out

Every greeting keeps its text as a [saved message](./messages.md), which the commands call a template. An edit to it reaches the next greeting. If it is deleted, or an edit makes it invalid for that greeting, NeonFlux sends the copy saved when the greeting was set up

The completion role of the checklist follows the same rules as other roles NeonFlux gives, comes once per membership and is never removed afterwards. A member who is timed out, quarantined or has not accepted configured rules cannot receive it

## Commands

Each of `!welcome`, `!welcome dm` and `!goodbye` takes the same forms

| Command                                                 | What it does                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------- |
| `!welcome set #channel <text>`                          | Saves the text, picks the channel and turns the welcome on          |
| `!welcome dm set <text>`                                | The same for the DM greeting                                        |
| `!goodbye set #channel <text>`                          | The same for the goodbye                                            |
| `!welcome on\|off`                                      | Turns a greeting on or off. Same form for `dm` and `!goodbye`       |
| `!welcome preview`                                      | Sends a sample in the current channel                               |
| `!welcome configure <template> #channel join\|verified` | Uses a saved template and chooses when the welcome goes out         |
| `!welcome dm configure <template> join\|verified`       | The same for the DM greeting                                        |
| `!goodbye configure <template> #channel`                | Uses a saved template for the goodbye                               |
| `!welcome mentions on\|off`                             | Also notifies whoever the text mentions. Same for `!goodbye`        |
| `!welcome show`, `!welcome status <number>`             | Shows the settings, or one greeting from the history                |
| `!welcome history [next]`                               | Lists recent greetings of every route                               |
| `!welcome member @user`                                 | Shows when a member joined and whether they are still in the server |
| `!welcome clear`                                        | Removes the greeting's settings                                     |
| `!welcome rate <1-60>`                                  | Sets greetings a minute, 10 by default. The first five go at once   |
| `!welcome retention <30-3650>`                          | Sets how many days history is kept, 30 by default                   |

The newcomer checklist has its own:

| Command                                                       | Who      | What it does                                      |
| ------------------------------------------------------------- | -------- | ------------------------------------------------- |
| `!onboarding`                                                 | Everyone | Shows the member's own checklist and what is left |
| `!onboarding on\|off`                                         | Admins   | Turns the checklist on or off                     |
| `!onboarding status`                                          | Admins   | Shows the checklist as configured                 |
| `!onboarding add rules`, `!onboarding add panel\|menu <name>` | Admins   | Adds a step                                       |
| `!onboarding add link #channel "line"`                        | Admins   | Adds a channel to visit                           |
| `!onboarding remove <position>`                               | Admins   | Removes a step                                    |
| `!onboarding delivery welcome\|dm`                            | Admins   | Chooses the greeting that carries it              |
| `!onboarding role @role\|none`                                | Admins   | Sets or clears the role for everyone who finishes |
| `!onboarding reconcile @user`                                 | Admins   | Checks that role after an unconfirmed change      |

In chat, owners and Administrators set up greetings and the checklist. On the dashboard, Manage community is enough for greetings, while the checklist still needs the owner or an Administrator

## Limits

- A greeting is at most 2,000 characters. If filled-in names make it longer, the parts that grew are cut back to their length in the text
- While DEFCON is below 3, a queued greeting waits and is checked again every ten minutes. It goes out once DEFCON is 3 again, if its 24 hours have not passed
- A greeting that waits for the rules keeps the text as it was when the member joined
- At DEFCON 2, members cannot use `!onboarding`
