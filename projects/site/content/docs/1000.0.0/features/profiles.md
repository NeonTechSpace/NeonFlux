---
title: Profiles and showcases
searchTitle: Set up member profiles on Fluxer
description: Members share what they made and describe themselves on the website, and NeonFlux posts and shows it in chat
---

A profile is a short text about a member that `!profile` shows in chat. A showcase is a post about something a member made, with links and a picture, in a channel for it. Members write both on the website. Both start off

## Set it up

### On the dashboard

1. Open **Play**, **Profiles** and turn on the switch at the top. Members can fill in their profile
2. For showcases, open **Play**, **Highlights**, **Showcases**, choose the **Channel** and select **Save** in the bar at the bottom
3. Turn on the switch at the top of that page

### In chat

1. Send `!profile on`. Members can fill in their profile
2. For showcases, send `!showcase channel #showcase`
3. Send `!showcase on`

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !showcase channel #showcase
Sam: !showcase on
Sam: !profile on

Jo posts a showcase on the website
#showcase: A card with Jo's title, text and picture

Alex: !profile @Jo
NeonFlux: Shows what Jo wrote, the links and the level, in Jo's color
```

## Write a profile or showcase

Members sign in on the dashboard, choose the server and open **Your profile** or **Your showcases**. Staff who manage the server find both in the menu behind their picture

| In a showcase                                     | In a profile                   |
| ------------------------------------------------- | ------------------------------ |
| A title of up to 100 characters                   | A text of up to 300 characters |
| A text of up to 1,000 characters                  | Up to 3 links                  |
| Up to 3 links. The first picture among them shows | A color                        |

- The picture has to be a link that starts with `https://` and leads to a PNG, JPEG, GIF or WebP file. NeonFlux stores no files
- In a media channel, the picture also stands on the card in the gallery, if NeonFlux has Attach files there and the picture is no bigger than 8 MB
- Members change and delete their showcases on the website, and the post in the channel follows. A text that is not saved yet waits in the browser tab
- A profile also shows the member's [level](./leveling.md) and rank while levels are on. A member who signed up for a [birthday post](./birthdays.md) can choose to show the day and month, never a year or age

In a forum or media channel, every showcase becomes a post of its own. If the channel has tags, members choose them on the website too. Tags that only staff may set are not offered

## Limit how often and who

- `!showcase limit 3` lets every member have three showcases at a time, and `!showcase interval 1d` makes them wait a day between two
- `!profile cooldown 30s` makes a member wait before sending `!profile` again
- `!showcase access allow role @Artist` lets only that role post, and `!showcase access block user @Alex` keeps one member out. A block counts more than an allow. `!profile access` works the same way, for who may have a profile, use `!profile` and be shown by it

There is no limit and no wait until one is set

Where [rules](./verification.md) have to be accepted first, that comes before a showcase or a profile. Members in quarantine cannot change theirs

## Texts nobody wants to read

The server's [automod](./automod.md) rules for words, addresses, invites and deceptive links check a showcase or profile before it appears, also while automod is on watch only. A text that breaks a rule is refused, and the website tells the member which rule it was. They can correct it without starting over

NeonFlux notifies nobody with these texts, whatever is written in them

## Commands

| Command                                                                        | Who      | What it does                                                 |
| ------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------ |
| `!profile [@member]`                                                           | Everyone | Shows a profile                                              |
| `!showcase list [@member] [next]`                                              | Everyone | Lists the showcases, or those of one member                  |
| `!profile on\|off`, `!showcase on\|off`                                        | Managers | Turns profiles or showcases on or off                        |
| `!profile status`, `!showcase`                                                 | Managers | Shows the settings                                           |
| `!profile cooldown <time>\|none`                                               | Managers | Sets the wait between two `!profile` commands, up to an hour |
| `!showcase channel #channel\|none`                                             | Managers | Sets the channel                                             |
| `!showcase limit <1-50>\|none`                                                 | Managers | Limits the showcases of each member                          |
| `!showcase interval <time>\|none`                                              | Managers | Sets the wait between two showcases, from a minute to 7 days |
| `!showcase access allow\|block\|unallow\|unblock role\|user <mentions or IDs>` | Managers | Changes who may post                                         |
| `!showcase access`, `!showcase access allowed\|blocked [next]`                 | Managers | Shows who may post                                           |
| `!profile access allow\|block\|unallow\|unblock role\|user <mentions or IDs>`  | Managers | Changes who may use profiles                                 |
| `!profile access`, `!profile access allowed\|blocked [next]`                   | Managers | Shows who may use profiles                                   |

A time is written like `30s`, `5m`, `2h` or `1d`

## Limits

- For showcases, NeonFlux needs View channel, Send messages and Embed links in the channel. To delete a forum post, it needs Manage threads
- A member can send five requests a minute from the website, two at a time, and delete 30 showcases a minute. One that NeonFlux does not get to within two minutes is dropped
- Showcases are posted and changed only while [DEFCON](./moderation.md) is at 3
- A showcase whose sending was not confirmed is never sent again. Staff check it with [`!publish reconcile`](./messages.md)
- Only the member can change their showcase, so `!publish edit` and `!publish forget` refuse it
- After a change of the channel, older showcases stay where they are
