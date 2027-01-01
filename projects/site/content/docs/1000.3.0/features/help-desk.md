---
title: Help desk
searchTitle: Set up a help forum on Fluxer
description: Greets new help posts in a forum, closes them when solved, posts saved answers and warns staff before the thread limit
---

In a forum channel for questions, NeonFlux greets every new post, reminds its author when nobody answers and closes the post once it is solved. Staff answer common questions with one short command. The help desk starts off, and a server without a forum channel has to create one in Fluxer first

## Set it up

### On the dashboard

1. Open **Talk**, **Support**, **Help desk**
2. Choose the **Forum** and select **Add forum**. From now on, new posts there get a first answer
3. To change that text, edit **First answer** and select **Save** in the bar at the bottom

### In chat

1. Send `!helpdesk forum add #help`, with the name of a forum. The reply names any permission NeonFlux is missing there. From now on, new posts there get a first answer
2. To change that text, send `!helpdesk greeting Thanks for posting, someone will reply soon`

This needs the server owner, an Administrator or Manage community

## Example

```text
Jo opens a new post in #help
NeonFlux (in the post): Thanks for posting, someone will reply soon

Sam (in the post): !answer rules
NeonFlux (in the post): Server rules. Please read #rules first

Jo (in the post): !solved
NeonFlux (in the post): Marked as solved and closed. Send a message here to reopen it
```

## Close a solved post

The author or staff send `!solved` in the post. It gets the forum's `Solved` tag and closes, and any new message opens it again

NeonFlux adds that tag to the forum by itself if it has Manage channels. Without it, somebody creates the tag in the forum's settings, and `!solved` says so until then. `!helpdesk tag Answered` uses another tag

## Ready answers

A ready answer has a title and a text, and any staff member can post it in a channel or a help post

- On the dashboard, select **New answer** under **Ready answers for the team**
- In chat, send `!answer set rules "Server rules" "Please read #rules first"`

`!answer rules` posts it. Saving the same name again replaces the text

## Remind the author

When nobody has answered after 24 hours, NeonFlux mentions the author once and suggests adding details, which helps others answer. `!helpdesk nudge 12` changes the wait and `!helpdesk nudge off` stops it, as **Remind the author when nobody answered after** does on the dashboard

There is no reminder when the post is closed, locked or deleted, or when anyone except its author and bots wrote in it. A staff command counts as a message

## Continue in a private ticket

`!escalate help` in a post opens a [ticket](./tickets.md) in the category `help` for the post's author. Both link to each other, and the author is notified. The post of a [jailed](./jail.md) member needs a private category. It needs tickets to be on, and a support role of that category or an Administrator. While that ticket is open, a second `!escalate` in the post only names it

## Avoid the thread limit

Every forum post is a thread, and Fluxer allows 1,000 open threads per server. At that point nobody can start a new one

- `!helpdesk guard #staff-alerts` warns staff at 900, at most once a day
- `!helpdesk archive on` lets quiet threads close after the time their channel has set. Fluxer stores that time but does not use it, so new threads stay open for three days otherwise

On the dashboard, both are under **More options**. While one of them is on, NeonFlux counts the open threads it can see once an hour

## Commands

| Command                                                      | Who                | What it does                                                        |
| ------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------- |
| `!solved`                                                    | Post author, staff | Applies the solved tag and closes the post                          |
| `!answer <name>`                                             | Staff              | Posts a ready answer                                                |
| `!answer list [next]`                                        | Staff              | Lists the ready answers                                             |
| `!answer set <name> "title" "text"`, `!answer remove <name>` | Staff              | Saves, replaces or deletes a ready answer                           |
| `!escalate <ticket-category>`                                | Ticket staff       | Opens a ticket for the post's author                                |
| `!helpdesk`                                                  | Managers           | Shows the settings and the number of open threads                   |
| `!helpdesk forum add\|remove #forum`                         | Managers           | Chooses the forums the help desk serves                             |
| `!helpdesk greeting <text>\|off`                             | Managers           | Sets the first answer in each new post                              |
| `!helpdesk tag <name>`                                       | Managers           | Sets the tag `!solved` applies, `Solved` by default                 |
| `!helpdesk nudge <1-168>\|off`                               | Managers           | Sets the hours without an answer before the reminder, 24 by default |
| `!helpdesk guard #channel\|off`                              | Managers           | Warns staff in this channel near the thread limit                   |
| `!helpdesk archive on\|off`                                  | Managers           | Closes quiet threads after their channel's own time                 |

Staff here are the owner, Administrators and members with Manage community or Manage threads. Managers are the same without Manage threads

## Limits

- Up to 10 forum or media channels and 50 ready answers
- A first answer has 1 to 500 characters. A ready answer has a title of up to 100 and a text of up to 2,000. Mentions in it notify nobody
- Names of ready answers use up to 32 lowercase letters, digits, `-` and `_`
- NeonFlux needs View channel, Send messages in threads, Read message history and Manage threads in the forum
- Only posts created after the forum was added are greeted and reminded
- Fluxer allows 20 tags in a forum and 5 on a post. A post that already has 5 keeps the first four beside the solved tag
- `!helpdesk archive on` changes up to 25 threads a pass and needs Manage threads. Pinned posts keep their time, and a changed thread starts its wait again
- A member can have three open tickets, so `!escalate` is refused beyond that
