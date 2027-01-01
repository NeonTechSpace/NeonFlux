---
title: Link previews
searchTitle: Better link previews on Fluxer
description: Show a preview for X, TikTok, Instagram, Reddit and Bluesky links in Fluxer when the link shows none by itself
---

Links to X, TikTok, Instagram, Reddit and Bluesky often show no picture, or only a sign-in page. NeonFlux answers such a link with one that shows the post. Link previews start off

## Set it up

### On the dashboard

1. Open **Talk**, **Feeds**, **Link previews**
2. Turn on the switch at the top. It saves at once

### In chat

1. Send `!previews on`

This needs the server owner, an Administrator or Manage community

## Example

```text
Rin: https://x.com/someone/status/123
NeonFlux: https://fxtwitter.com/someone/status/123, with the text and picture of the post below

Sam: !previews host tiktok off
Sam: !previews ignore #links
```

## Leave some links alone

- `!previews host tiktok off` stops answers for one platform, and `!previews host tiktok default` brings them back
- `!previews ignore #links #news` leaves channels and their threads alone. The command replaces the whole list, and `!previews ignore none` empties it

On the dashboard, these are **Links from** and **Channels to leave alone**

A member can keep a single link without an answer by writing it `<https://like.this>`, in a spoiler or as code

## Preview sites

The pictures come from free websites that other people run. They see which post was shared, and can stop working at any time. If one does, `!previews host x example.com` uses another, with the address of a site that offers the same. On the dashboard, that is **Preview sites**

| Platform  | Site used at first |
| --------- | ------------------ |
| X         | `fxtwitter.com`    |
| TikTok    | `tnktok.com`       |
| Instagram | `kkinstagram.com`  |
| Reddit    | `rxddit.com`       |
| Bluesky   | `fxbsky.app`       |

## How it works

- NeonFlux waits 5 seconds. When Fluxer shows a picture, a video or the text of the post by then, there is no answer
- Only posts are answered, not profiles or searches. A message gets one answer with up to three links, and adding a link later brings none
- The answer notifies nobody and goes away with the message, unless NeonFlux restarted in between
- With Manage messages, NeonFlux also hides the empty preview of the original, if the message has no other link
- Members who may not show previews in a channel get none through NeonFlux either. Bots and [jailed](./jail.md) members get no answer

## Commands

| Command                                                                     | What it does                                                      |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `!previews on\|off`                                                         | Turns link previews on or off                                     |
| `!previews`                                                                 | Shows what is on, the preview sites and the ignored channels      |
| `!previews host x\|tiktok\|instagram\|reddit\|bluesky <site>\|default\|off` | Chooses the preview site of a platform, or leaves its links alone |
| `!previews ignore <#channels...>\|none`                                     | Sets the channels whose links get no answer                       |

## Limits

- NeonFlux needs View channel, Send messages, Embed links and Read message history where members share links
- Up to 500 ignored channels
- A server gets 20 answers in a row, then 30 a minute
- A preview site is written as a plain address, without `https://` or anything after it
- A server's own [custom command](./custom-responses.md) named `previews` answers instead of this one while it is on
- [Backups](./backup.md) leave these settings out
