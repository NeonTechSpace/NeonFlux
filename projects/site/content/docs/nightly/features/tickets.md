---
title: Tickets
searchTitle: Set up tickets on Fluxer
description: Private support channels that members open with a few questions and staff answer, close and keep a transcript of
---

A member asks for help, answers a few questions in a DM and gets a channel of their own with the staff. Closing it keeps a transcript. Tickets start off

## Set it up

### On the dashboard

1. Open **Talk**, **Support**, **Tickets**. The form for the first kind of ticket is already open
2. Type a **Name** such as `help`, choose the **Channel with the ticket message** and the **Team roles** that answer, and add **Questions to ask first**
3. Select **Create category**. Tickets are on, and the chosen channel shows a message members react to with 🎫

The messages members will read stand beside the form and follow it before anything is saved. **Alex**, **Team** and **Others** show the server as the member, the support team and everyone else see it while a ticket is open

Choosing team roles or the channel needs the server owner or an Administrator

### In chat

1. Send `!ticket category create help private none @Support`. The Support role answers these tickets
2. Send `!ticket question help add What is the problem?`. Each question is asked before a ticket opens
3. Send `!ticket module on`
4. Send `!ticket panel help #get-help`. Members react with 🎫 under the message it posts

All four need the server owner or an Administrator

## Example

```text
Mara: !ticket open help
NeonFlux: Look at your direct messages. NeonFlux asks what it needs to know there

NeonFlux (DM): What is the problem? (1 of 1)
Mara (DM): My role disappeared after I joined
NeonFlux (DM): That was the last question. Reply send, which opens the private ticket
Mara (DM): send
NeonFlux (DM): Ticket #1 opened in #ticket-1

Sam (in the ticket): !ticket claim
Sam (in the ticket): The role is back, please check again
Sam (in the ticket): !ticket close
```

## Open a ticket

A member reacts with 🎫 on the ticket message or sends `!ticket open` in any channel. The questions always come by DM. Any message there answers the current question, except these words:

| Word     | What it does                                            |
| -------- | ------------------------------------------------------- |
| `back`   | Clears the previous answer and asks that question again |
| `cancel` | Stops the request                                       |
| `send`   | Opens the ticket, once every question is answered       |

- Before the first question and again at the end, NeonFlux says who will be able to read the conversation
- A member who does not accept DMs from the server gets no ticket. After a reaction, the 🎫 disappears so they can react again later
- A request that is not sent within a day is dropped
- When someone clears the reactions of the ticket message, NeonFlux puts its 🎫 back
- Reacting again before the ticket is open sends the current question once more
- Up to 10 people who reacted while NeonFlux was away get their questions once it is back. It takes back the reactions of the others, so they can react again
- If tickets do not open, `!setup tickets` names the permission NeonFlux is missing

## Work in a ticket

The first message in a ticket names the member and the category, and mentions the support roles. Fluxer notifies them when the role allows mentions, or when NeonFlux has Mention everyone. `!ticket category set help mention off` stops that, as **Mention the team in a new ticket** does on the dashboard

Staff write in the ticket's channel like in any other. Commands sent there need no ticket number

- `!ticket claim` shows who takes care of it. Only that person or an Administrator can release it again
- `!ticket priority high` marks what is urgent
- `!ticket reply We are looking into it` answers in NeonFlux's name
- `!ticket close` takes away the member's send access, and `!ticket reopen` gives it back. The member who opened the ticket can do both too
- `!ticket add @Robin` lets one more member into a private ticket, up to 10, and mentions them there. `!ticket remove @Robin` takes them out again. They can write until the ticket closes, and staff commands stay with the staff
- `!ticket intake 12` shows the answers the member gave before ticket 12 opened, in a DM with NeonFlux or in a channel only the support roles can see
- `!ticket list` shows the open tickets first, and `!ticket list closed` only the closed ones. In a channel, both leave out tickets that others there may not see, and `!ticket show` follows the same rule
- `!ticket note 12 add Paid twice, waiting for the bank` keeps a note about ticket 12 that the member never sees. Notes work in a DM with NeonFlux or in a channel only the support roles can see

## Ready answers

A ready answer posts a [saved message](./messages.md) with one short command

- On the dashboard, open a category and **Ready answers for the team**, choose the saved message and select **Add answer**
- In chat, `!ticket canned help set refund refund-steps` gives the saved message `refund-steps` the name `refund` in the category `help`

In a ticket, `!ticket reply canned refund` posts it. An edit of the saved message reaches the next reply, and if it is deleted the last good copy is sent

## Who can read a ticket

A category is `private` or `public`. In a private one, only the member, the support roles, the owner and Administrators see the channel. In a public one, everyone does. The answers to the questions never appear in the channel

To let someone else into a private ticket, add their role to the category's support roles. While a channel permission lets another person or role see the ticket, NeonFlux does not reply in it, close it or save its transcript, and names who it is

Support roles belong to tickets alone and are separate from [moderation staff roles](./moderation.md). In a category without any, only the owner and Administrators answer. A change to a category reaches new tickets, not those already open

## Transcripts

Every close saves what was written in the ticket's channel and its public threads: the author, time, text, attachment links, embed text and sticker names. Private threads are left out. Closing again after a reopen adds only the new messages

`!ticket transcript 12 file` sends the transcript of ticket 12 as a text file. It answers in a DM, in the private ticket channel, or in a channel only the people of that ticket can see

A transcript that cannot be saved is tried again every 10 minutes, six times in all. After that, `!ticket show` names the fix and `!recovery` lists the ticket. Deleting its channel then needs `!ticket delete 12 confirm anyway`, since the conversation is lost with it

## Commands

For members:

| Command                                                | What it does                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| `!ticket open [category]`                              | Opens a ticket. With one category on, its name can be left out |
| `!ticket list [closed] [next]`                         | Lists the tickets the member can see, open ones first          |
| `!ticket categories [next]`                            | Lists the kinds of tickets                                     |
| `!ticket show [ticket]`                                | Shows a ticket's state, people, channel and transcript         |
| `!ticket close [ticket]`, `!ticket reopen [ticket]`    | Closes a ticket or opens it again                              |
| `!ticket answer <request> <1-25> <answer>`             | Answers one question by its number, in a DM                    |
| `!ticket review <request>`, `!ticket cancel <request>` | Shows the answers so far or stops, in a DM                     |
| `!ticket submit <request> private\|public`             | Opens the ticket, in a DM                                      |

For staff. The member who opened the ticket can use the rows marked with requester:

| Command                                                                                | Who                | What it does                                                  |
| -------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| `!ticket claim [ticket]`, `!ticket unclaim [ticket]`                                   | Support            | Takes or releases a ticket                                    |
| `!ticket priority [ticket] low\|normal\|high\|urgent`                                  | Support            | Sets the priority                                             |
| `!ticket add [ticket] @user`, `!ticket remove [ticket] @user`                          | Support            | Lets one more member into a private ticket, or takes them out |
| `!ticket reply <text>`                                                                 | Support            | Posts a reply in the ticket the command was sent in           |
| `!ticket reply <ticket> "text"`                                                        | Support            | Posts a reply in another ticket. The text needs the quotes    |
| `!ticket reply [ticket] canned <name>`                                                 | Support            | Posts a ready answer                                          |
| `!ticket note <ticket> add <text>`                                                     | Support            | Adds a private staff note                                     |
| `!ticket note <ticket> list [next]\|show <note>`                                       | Support            | Lists the notes or reads one in full                          |
| `!ticket intake <ticket>`                                                              | Support, requester | Shows the answers given before the ticket opened              |
| `!ticket transcript <ticket> list [next]\|show <transcript> [next]\|file [transcript]` | Support, requester | Lists, reads or downloads transcripts                         |
| `!ticket transcript <ticket> capture`                                                  | Support, requester | Brings the transcript up to date now                          |
| `!ticket attempt <ticket> [try]`                                                       | Support, requester | Shows what the last action on the ticket did                  |
| `!ticket reconcile <ticket>`                                                           | Support, requester | Checks a close, reopen or opening that Fluxer did not confirm |

For the owner and Administrators:

| Command                                                                        | Who    | What it does                                                        |
| ------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------- |
| `!ticket module on\|off`, `!ticket settings`                                   | Admins | Turns tickets on or off, or shows the settings                      |
| `!ticket category create <name> private\|public #parent\|none @roles...\|none` | Admins | Adds a category. The parent is the channel category tickets open in |
| `!ticket category show\|delete <name>`                                         | Admins | Shows or deletes a category                                         |
| `!ticket category set <name> description <text>`                               | Admins | Sets what members read about it                                     |
| `!ticket category set <name> visibility private\|public`                       | Admins | Sets who sees new tickets                                           |
| `!ticket category set <name> parent #category\|none`                           | Admins | Sets where its channels go                                          |
| `!ticket category set <name> staff @roles...\|none`                            | Admins | Sets its support roles                                              |
| `!ticket category set <name> mention on\|off`                                  | Admins | Sets whether a new ticket mentions the support roles                |
| `!ticket category set <name> enabled on\|off`                                  | Admins | Turns a category on or off                                          |
| `!ticket question <category> add <question>`                                   | Admins | Adds a question                                                     |
| `!ticket question <category> set <1-25> <question>`                            | Admins | Changes a question                                                  |
| `!ticket question <category> remove <1-25>\|clear`                             | Admins | Removes one question or all of them                                 |
| `!ticket canned <category> set <name> <template>`                              | Admins | Adds or changes a ready answer                                      |
| `!ticket canned <category> remove <name>\|list [next]`                         | Admins | Removes or lists ready answers                                      |
| `!ticket panel <category> #channel\|remove`, `!ticket panels [next]`           | Admins | Posts, removes or lists the messages members react to               |
| `!ticket retention <1-365>`                                                    | Admins | Sets how many days a closed ticket's text is kept                   |
| `!ticket delete <ticket> confirm [anyway]`                                     | Admins | Deletes a closed ticket's channel                                   |
| `!ticket erase <ticket> confirm`                                               | Admins | Erases the stored answers, notes and transcripts                    |
| `!ticket abandon <ticket>`                                                     | Admins | Frees the member's place when an opening was never confirmed        |

Ticket commands work in server channels and in a DM. In [multi mode](./first-steps.md#direct-messages), a DM command needs the server ID, as in `!ticket --server 123456789012345678 review 1`

On the dashboard, Manage community is enough for everything except support roles and the messages members react to

## Limits

- A member can have three open tickets and three unfinished requests at a time
- Up to 25 questions per category, each at most 200 characters. An answer is text only, at most 2,000 characters
- Up to 250 support roles per category, and one message to react to. A new one replaces the old
- A closed ticket's text is kept for 30 days unless changed, counted from the close. After that, or after an erase, the ticket cannot be reopened
- Erasing and the end of that time remove stored copies only. The channel stays until an Administrator deletes it
- NeonFlux needs Manage channels and Manage roles to open tickets. In the channel with the ticket message it needs View channel, Send messages, Add reactions and Read message history
- Closing is refused while another role or member is allowed to write in that ticket's threads or channel. The answer names them, and staff have to remove that permission first
- Deleting a ticket's channel in Fluxer closes the ticket. If NeonFlux was offline at that moment, `!ticket reconcile` does it
- NeonFlux never repeats a close, reopen or opening whose result Fluxer did not confirm. `!ticket reconcile` checks the channel and records what it finds
- At [DEFCON](./moderation.md) 2, members cannot use tickets. At 1, only the owner and Administrators can close, reopen, delete or erase them
- A member who is timed out or quarantined cannot open tickets, and a [jailed](./jail.md) member can open only private ones
