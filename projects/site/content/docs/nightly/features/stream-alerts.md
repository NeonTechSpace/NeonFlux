---
title: Stream alerts
searchTitle: YouTube and Twitch alerts on Fluxer
description: Post channel alerts when followed YouTube channels upload videos or Twitch streamers go live, using push webhooks with no polling or YouTube API key
---

NeonFlux posts a card when a followed YouTube channel uploads a video or a followed Twitch streamer goes live. Nothing is posted until the first channel is followed

## Set it up

### On the dashboard

1. Open **Talk**, **Feeds**, then **Twitch** or **YouTube**
2. Enter the **Twitch name or link**, or the ID of the YouTube channel, and choose the channel to **Post in**
3. Select **Follow channel**. The next stream or video is announced there

### In chat

1. For Twitch, send `!twitch add examplestreamer #live`
2. For YouTube, send `!youtube add UCxxxxxxxxxxxxxxxxxxxxxx #uploads`, with the ID of the YouTube channel
3. Send `!twitch test examplestreamer` to see a test card in the channel. `!youtube test` does the same with the channel's name

This needs the server owner, an Administrator or Manage community

## Example

```text
Sam: !twitch add examplestreamer #live
Sam: !twitch test examplestreamer
#live: A card marked as a test, with a link to the Twitch channel

examplestreamer goes live
#live: A card with the title, the game and a picture of the stream
```

## Find the YouTube channel ID

It starts with `UC` and has 24 characters. On the channel's page on YouTube, select **more** in its description, then **Share channel** and **Copy channel ID**

A link with `/channel/UC...` works too. An `@handle` or a link with one does not

## YouTube or Twitch is not connected

When the page or the command says so, whoever hosts NeonFlux has to [set it up](../self-hosting/optional-services.md) first. The page has a message to copy for them

## What is announced

- **YouTube:** Every new video, and also livestreams, premieres and Shorts. YouTube can report a stream or premiere when it is planned, so a card can come before it starts
- **Twitch:** The start of a live stream. When a stream drops and starts again, Twitch counts it as a new one, so a second card follows
- Videos and streams from before the follow are not posted, so a streamer who is live already is announced next time
- A new title or another change to a video brings no second card
- Titles notify nobody. In a forum channel, every card becomes a post of its own

## Mention a role

Each followed channel can mention one role with its cards. On the dashboard, choose the **Role to mention**. In chat, name it after the channel:

- `!twitch add examplestreamer #live @Stream fans` mentions the role with every card
- `!twitch add examplestreamer #live none` stops that

`!youtube add` takes the same. Fluxer notifies the members only when anyone may mention the role, or when NeonFlux has **Mention everyone** in the channel. A test card mentions nobody

## Move, stop and restart alerts

- `!twitch add examplestreamer #new-channel` moves the alerts of a streamer the server follows already. For YouTube, `!youtube add` does the same, and takes the channel's name as well
- `!twitch remove examplestreamer` stops them. On the dashboard, that is **Stop following** in the row
- If the channel was deleted, or NeonFlux cannot see it or post there, the alerts turn off, and a note goes to the server's system channel. **Start again** in the row or the `add` command brings them back

## An alert is missing

`!twitch status` and `!youtube status` show whether alerts are on. With a name, they also show the last notice from the site, the last card and any problem. On the dashboard, that is **Is something missing?** in the row

- The first alert of a YouTube channel can take a few minutes, because YouTube confirms the follow first
- When YouTube knows no channel with the ID, the status says so. Remove that one and add the right ID
- NeonFlux only knows what YouTube and Twitch report. It never searches the sites itself
- Alerts wait while [DEFCON](./moderation.md) is below 3. A stream is dropped after two hours and a video after a day
- A video that was published more than seven days earlier is not announced
- A card whose sending was not confirmed is not sent again

## Commands

`!twitch` and `!youtube` take the same forms. A name is the one the site shows, in upper or lower case

| Command                                     | What it does                                                       |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `!twitch add <name-or-link> #channel`       | Follows a streamer, or moves and restarts the alerts               |
| `!youtube add <channel-ID> #channel`        | Follows a YouTube channel, or moves and restarts the alerts        |
| `!twitch add <name-or-link> #channel @role` | The same, and mentions the role with every card. `none` stops that |
| `!youtube add <channel-ID> #channel @role`  | The same for a YouTube channel                                     |
| `!twitch status [name]`                     | Shows the followed streamers, or one in detail                     |
| `!youtube status [name]`                    | Shows the followed YouTube channels, or one in detail              |
| `!twitch test <name>`                       | Posts a test card now                                              |
| `!youtube test <name>`                      | Posts a test card now                                              |
| `!twitch remove <name>`                     | Stops following a streamer                                         |
| `!youtube remove <name>`                    | Stops following a YouTube channel                                  |

## Limits

- Up to 10 YouTube channels and 10 Twitch streamers
- NeonFlux needs View channel, Send messages and Embed links in the channel, which can be a text, announcement or forum channel
- One card per video and per stream
- NeonFlux forgets an alert after 30 days. The card stays

YouTube alerts fall under YouTube's [Terms of Service](https://www.youtube.com/t/terms) and Google's [Privacy Policy](https://policies.google.com/privacy), and Twitch alerts under Twitch's [Terms of Service](https://www.twitch.tv/p/en/legal/terms-of-service/) and [Privacy Notice](https://www.twitch.tv/p/en/legal/privacy-notice/)
