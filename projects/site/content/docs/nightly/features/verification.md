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

1. They react to the rules, open the private link they get, sign in and select **Start**. `!verify` sends a new link
2. A glowing spark lies in a whirl of turning dots. Once it is taken, with a mouse, a finger, a pen or the arrow keys, the whirl wanders off
3. They keep the spark in the whirl until its light is full, which takes about nine seconds. Outside the whirl the light drains fast, and without light the try is over
4. The role arrives, and the page says so

A link lasts ten minutes and works only for the account that got it. After **Start** there are 90 seconds and two tries, and reloading does not restart them

## When someone cannot do it

Following motion is not possible for everyone. **Let the staff decide instead** on the page shows a command with a reference. The member passes it on, and an Administrator lets them in by sending it, as in `!verify review <reference>`. Many starts from one connection are sent the same way, and no IP address is stored for that

> **Experimental:** The check stops guessing, screenshots and recordings. It does not stop a script that reads the moving dots

## Ask Cloudflare too

This is recommended, since Cloudflare also spots programs that steer a browser. Members then pass its check before **Start**, mostly without doing anything. It starts off

1. The person hosting the bot sets up [Cloudflare Turnstile](../self-hosting/optional-services.md#turnstile-for-verification) once
2. Tick **Ask Cloudflare too** in **Welcome**, **Verification** and select **Save**, or send `!verify cloudflare on`

## Change the rules

Sending `!verify set` again with `confirm` at the end posts a new message with the new text, role, emoji or channel. Every member then accepts the rules again, because an acceptance belongs to the exact text the member saw

For rules with an embed, write a [saved message](./messages.md) first:

1. Send `!publish create rules` and `!publish set rules title "Rules of the server"`
2. Send `!verify configure @Member ✅`
3. Send `!verify publish #rules rules`, and `!verify module on` if verification is off

## How it works

- Until a member accepts the rules, role grants, temporary roles, events and birthdays wait for them. That holds from the moment the panel has a role or a posted message, even with verification off
- [Roles given on joining](./roles.md#autorole) wait for the rules too
- `!verify status` tells a member whether the acceptance was saved and the role arrived
- NeonFlux gives only ordinary roles, never the everyone role or a staff role. It needs Manage roles and a role above the access role

## Commands

| Command                                     | Who      | What it does                                                                                            |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| `!verify`                                   | Everyone | Says what is left: react, open the link or nothing                                                      |
| `!verify status`                            | Everyone | Shows whether the acceptance was saved and the role arrived                                             |
| `!verify set #channel @role <emoji> "text"` | Admins   | Posts the rules and turns verification on. A final `confirm` replaces a posted message                  |
| `!verify module on\|off`                    | Admins   | Turns verification on or off                                                                            |
| `!verify cloudflare on\|off`                | Admins   | Asks Cloudflare too, or not, where the host set it up                                                   |
| `!verify review <reference>`                | Admins   | Lets in a member who cannot do the web check                                                            |
| `!verify configure @role <emoji>`           | Admins   | Chooses the role and the emoji without posting                                                          |
| `!verify publish #channel <name>`           | Admins   | Posts the rules from a saved draft                                                                      |
| `!verify reconcile [@user] [next]`          | Admins   | Checks access roles again after a change Fluxer did not confirm                                         |
| `!verify withdraw [@user]`                  | Admins   | Takes a member's access role back                                                                       |
| `!verify retire`                            | Admins   | Takes the rules message out of use and takes its roles back. `!verify retire next` goes on after a stop |

## Limits

- Each server hands out at most 500 new web check links an hour
- A role change Fluxer does not confirm is never repeated, so staff check it with `!verify reconcile`
- `!health` warns when a role feature is on without verification while the server has a Fluxer verification level, since Fluxer skips that level for any member who holds a role
