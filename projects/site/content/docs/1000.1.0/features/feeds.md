---
title: Bluesky and X
searchTitle: Bluesky and X posts in Fluxer channels
description: Bluesky and X feeds that post new posts from followed accounts in a Fluxer channel. X is untested against the real service and needs the host's paid key
---

NeonFlux posts what followed Bluesky and X accounts write in a channel of the server. Nothing is posted until an account is followed

## Set it up

### On the dashboard

1. Open **Talk**, **Feeds**, **Bluesky and X**
2. Enter the name of the account or a link to it, and choose the channel to **Post in**
3. Select **Follow account**. Its next post appears in the channel

### In chat

1. Send `!feed add bluesky example.bsky.social #announcements`. The next post of the account appears in the channel
2. Send `!feed test example.bsky.social` to see now how a post looks

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !feed add bluesky example.bsky.social #announcements
Sam: !feed test example.bsky.social
#announcements: A card marked as a test, with the text and the picture of a post

Sam: !feed status
Sam: !feed remove example.bsky.social
```

## Follow an X account

On the dashboard, choose **X** as the **Service**. In chat, `!feed add x example #announcements` does the same. Both work only when whoever hosts NeonFlux has added a [paid X key](../self-hosting/optional-services.md#x-feeds)

X has been tested against a copy of its published description, never against the real service

## Which posts appear

Own posts of the account, also when they quote someone. Left out are:

- Reposts, replies and pinned posts
- Bluesky posts labelled `porn`, `sexual`, `nudity` or `graphic-media`, and X posts marked as sensitive
- Bluesky posts hidden by moderation, and accounts that show themselves only to people who are signed in
- Everything from before the follow

Each card links to the post and shows the author, the start of the text and the first picture. Names in the text notify nobody. In a forum channel, every card becomes a post of its own

To mention a role with every card, choose the **Role to mention** on the dashboard, or name it after the channel, as in `!feed add bluesky example.bsky.social #announcements @News`. `none` in its place stops that. Fluxer notifies the members only when anyone may mention the role, or when NeonFlux has **Mention everyone** in the channel

## A post is missing

`!feed status example.bsky.social` shows the last check, the last post and any problem

- Bluesky is checked every 5 minutes and X every 30. When NeonFlux follows many accounts, it takes longer
- If the channel was deleted, or NeonFlux cannot see it or post there, the account stops, and a note goes to the server's system channel. The `add` command or **Start again** on the dashboard brings it back
- After an outage, at most the 5 newest posts of an account follow, and none older than a day. What an account wrote while its follow was stopped is not posted later
- After a longer outage of a service, NeonFlux waits up to six hours between its checks. Adding the account again checks it at once, unless the service asked to wait
- Cards wait while [DEFCON](./moderation.md) is below 3
- A card whose sending was not confirmed is not sent again. [`!publish reconcile`](./messages.md) checks it
- A bot that reaches its [usage limit](../self-hosting/optional-services.md#bill-guard-budget) stops checking for a while. X accounts also wait for the next month once the paid reads of a month are used up

## Commands

| Command                                     | What it does                                               |
| ------------------------------------------- | ---------------------------------------------------------- |
| `!feed add bluesky <name-or-link> #channel` | Follows a Bluesky account, or moves and restarts its posts |
| `!feed add x <name-or-link> #channel`       | The same for an X account                                  |
| `!feed add <service> <name> #channel @role` | The same, and mentions the role. `none` stops that         |
| `!feed status [name]`                       | Shows the followed accounts, or one in detail              |
| `!feed test <name>`                         | Posts a test card, with the latest post NeonFlux knows     |
| `!feed remove <name>`                       | Stops following an account                                 |

A Bluesky name without a dot means its `.bsky.social` address. When two accounts have the same name, the service goes first, as in `!feed remove x alice`

## Limits

- Up to 10 accounts, counted together with the stores of [Free games](./free-games.md)
- NeonFlux needs View channel, Send messages and Embed links in the channel, which can be a text, announcement or forum channel

YouTube and Twitch are in [Stream alerts](./stream-alerts.md)
