---
title: Verification
searchTitle: Set up verification on Fluxer
description: Gate new Fluxer members behind a rules message and a short visual check in the browser, with Cloudflare on top if wanted and staff assistance
---

New members react to the rules, pass a short visual check in the browser and get a role that opens the server. Verification starts off

## Set it up

The server needs a role that lets members see its channels, such as **Member**, below the NeonFlux role. The check runs on the [dashboard](../self-hosting/dashboard.md), so verification needs one

### On the dashboard

1. Open **Welcome**, **Verification**. The form for the rules message is already open
2. Choose the emoji, the role and the channel, and write the rules
3. Select **Create and post**, and turn on the switch at the top if it is off

The direct messages newcomers get stand at the end of the page

### In chat

1. Send `!verify set #rules @Member ✅ "Read the rules and react"`. NeonFlux posts the message and turns verification on

## Example

```text
Sam: !verify set #rules @Member ✅ "Read the rules and react"
NeonFlux: Rules verification is on

Jo reacts with ✅ on the rules message
NeonFlux (DM to Jo): Sends a private link
Jo passes the check and receives the Member role
```

## What a member does

1. They react to the rules, open the private link they get, sign in and select **Start**. `!verify` sends a new link, and so does taking the reaction off and adding it again
2. A glowing spark lies in a whirl of turning dots. Once it is taken, with a mouse, a finger, a pen or the arrow keys, the whirl wanders off
3. They keep the spark in the whirl until its light is full, which takes about twelve seconds. Outside the whirl the light drains fast and its ring breaks into pieces, and without light the try is over
4. The role arrives, and the page says so

A link lasts ten minutes and works only for the account that got it. After **Start** there are two minutes and three tries, and reloading does not restart them. When all three are used up, the next link comes five minutes after that start, and the page counts the time down

When the link cannot reach them, such as with closed direct messages, a note under the rules says what to do and goes away after 15 seconds

## People who were there before

Verification is about everyone in the server, not only about newcomers. Until someone is verified, NeonFlux gives them no roles, and the role picker says to accept the rules first. People who are trusted already do not have to do the check for that:

| Who                                              | What is left to do                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| The server owner and Administrators              | Nothing. NeonFlux gives them the role, so Fluxer shows them as verified  |
| Members who already have the role the rules give | Nothing. Whoever got it from staff or another bot counts as verified     |
| Trusted members without that role                | Let them in with one of the three ways below, or have them react as well |
| Everyone else                                    | They react to the rules and pass the check, like newcomers               |

### Let someone in without the check

- **On the dashboard:** Open **Welcome**, **Verification**. **Members** lists who is not verified yet and finds anyone by name. Select **Mark as verified**, and NeonFlux gives them the role. Everyone with Manage community can do that
- **With their reference:** A member who got a link but cannot do the check finds a reference in that message and on the page. Once they passed it on, an Administrator sends `!verify review <reference>`
- **In Fluxer:** Give them the role the rules give. That counts too

### Take it back

**Revoke** in the same list takes the role away, whoever gave it. The member reacts to the rules again to get back in. Everyone marked or revoked on the dashboard is in **Run**, **History**

## When someone cannot do it

Seeing the dots or following their motion is not possible for everyone. **Let the staff decide instead** on the page shows a command with a reference. The member passes it on, and an Administrator lets them in by sending it, as in `!verify review <reference>`. Many starts from one connection are sent the same way, and no IP address is stored for that

> **Experimental:** The check stops guessing, screenshots and recordings. It does not stop a script that reads the moving dots

## Ask Cloudflare too

This is recommended, since Cloudflare also spots programs that steer a browser. Members then pass its check before **Start**, mostly without doing anything. It starts off

1. The person hosting the bot sets up [Cloudflare Turnstile](../self-hosting/optional-services.md#turnstile-for-verification) once
2. Tick **Ask Cloudflare too** in **Welcome**, **Verification** and select **Save**, or send `!verify cloudflare on`

## Kick who never verifies

Newcomers who joined and went quiet can go by themselves. Each has 24 hours from joining. Then NeonFlux sends them a direct message that says why and kicks them. They can join again at any time. This starts off

- **On the dashboard:** Tick **Kick who does not verify** in **Welcome**, **Verification**, change the hours if 24 do not fit, and select **Save**
- **In chat:** Send `!verify kick on`, or a time of its own such as `!verify kick 12h` or `!verify kick 3d`

Only people who join after it was turned on count, so nobody who is in the server already is kicked. A new time counts for those who join from then on, and whoever is waiting keeps the time they joined with

Some are left alone:

- Whoever is verified, got the role by hand or never has to verify
- Someone who asked for a link and can still use it, or takes the check at that moment
- Members in a timeout, a quarantine or a jail. After a timeout the time starts over
- Everyone, while nobody can verify: DEFCON is below 3, verification is off, the rules are not posted, or NeonFlux cannot give the role. Their time starts over once it is possible again

NeonFlux needs Kick members for this and a role above the member's. When it cannot kick someone, one note in the server names the fix. Every kick is in **Run**, **History**

## Change the rules

The text can change at any time, and everyone stays verified. Edit it in **Welcome**, **Verification** and select **Save changes**, or send `!verify set` again with the same channel, role and emoji and the new text. NeonFlux edits the message where it stands

Another role, emoji or channel takes a new message, and so does **Post it again as a new message**. Everyone who was verified by NeonFlux then accepts the rules again. The owner, Administrators and members whom staff gave the role by hand do not have to. In chat this asks for `confirm` after `set`, as in `!verify set confirm #rules @Member ✅ "Read the new rules"`

For rules with an embed, write a [saved message](./messages.md) first:

1. Send `!publish create rules` and `!publish set rules title "Rules of the server"`
2. Send `!verify configure @Member ✅`
3. Send `!verify publish #rules rules`, and `!verify on` if verification is off

`!publish edit <post number> rules` puts a later change of the saved message into the rules

## How it works

- Until a member is verified, role grants, temporary roles, events and birthdays wait for them. That holds from the moment the panel has a role or a posted message, even with verification off
- [Roles given on joining](./roles.md#autorole) wait for the rules too
- Nobody can verify while [DEFCON](./moderation.md#defcon) is below 3, and a flood of joins can lower it by itself. Members read that verification is not open. Once it is 3 again, they send `!verify`, or take their reaction off and add it again
- `!verify status` tells a member whether the acceptance was saved and the role arrived
- NeonFlux gives only ordinary roles, never the everyone role or a staff role. It needs Manage roles and a role above the access role. When it cannot give the access role any more, one note in the server names the fix
- Someone who reacted while NeonFlux was away gets the link once it is back, if they joined within the last day

## Commands

| Command                                     | Who      | What it does                                                                                                                 |
| ------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `!verify`                                   | Everyone | Says what is left: react, open the link or nothing                                                                           |
| `!verify status`                            | Everyone | Shows whether the acceptance was saved and the role arrived                                                                  |
| `!verify set #channel @role <emoji> "text"` | Admins   | Posts the rules and turns verification on, or changes the text of the posted ones. `confirm` after `set` posts a new message |
| `!verify on\|off`                           | Admins   | Turns verification on or off                                                                                                 |
| `!verify cloudflare on\|off`                | Admins   | Asks Cloudflare too, or not, where the host set it up                                                                        |
| `!verify kick on\|off\|<time>`              | Admins   | Kicks newcomers who do not verify in time, 24 hours unless a time such as `12h` or `3d` is named                             |
| `!verify review <reference>`                | Admins   | Lets in a member who cannot do the web check                                                                                 |
| `!verify configure @role <emoji>`           | Admins   | Chooses the role and the emoji without posting                                                                               |
| `!verify publish #channel <name>`           | Admins   | Posts the rules from a saved draft                                                                                           |
| `!verify reconcile [@user] [next]`          | Admins   | Checks access roles again after a change Fluxer did not confirm                                                              |
| `!verify withdraw [@user]`                  | Admins   | Takes a member's access role back                                                                                            |
| `!verify retire`                            | Admins   | Takes the rules message out of use and takes its roles back. `!verify retire next` goes on after a stop                      |

## Limits

- A member gets a new link at most once a minute and five times an hour. After a failed check they can ask for the next one at once. After the fifth, they have to wait
- Each server hands out at most 500 new web check links an hour. One note in the server says when they are used up
- A role change Fluxer does not confirm is never repeated, so staff check it with `!verify reconcile`
- `!health` warns when a role feature is on without verification while the server has a Fluxer verification level, since Fluxer skips that level for any member who holds a role
