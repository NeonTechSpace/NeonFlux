// The feature pages' facts. Each page, its title and description, the menu, the footer and llms.txt read them here.
// `h` is the headline, `title` what a search result shows and `intro` the first sentences about it.
// `type` is what to send in chat, with what happens where the command does not say it, `click` is the way there on the dashboard, `know` is what to know first
import { areaById } from "./areas.js"

export const repoUrl = "https://github.com/NeonTechSpace/NeonFlux"
/** NeonTechSpace, the home of NeonFlux and Fluxerly.js */
export const orgUrl = "https://neontechspace.com/"
/** NeonSpace, the server NeonFlux runs on */
export const communityUrl = "https://fluxer.gg/3mLzbf87"

export const FE = [
    {
        k: "mod",
        n: "Moderation",
        h: "Moderation for Fluxer",
        title: "Fluxer moderation bot with cases and appeals",
        intro: "NeonFlux is a Fluxer moderation bot for staff who want a record. They warn, time out, kick and ban with short commands, every action gets a case number, and the member hears why by DM",
        area: "protect",
        l: "Warn, time out, kick and ban, with a record of every case",
        desc: "Moderation for Fluxer servers with numbered cases, DM notices, warning limits, appeals, private member reports and limited staff rights",
        d: "moderation",
        say: "Every action leaves a case",
        type: [
            ["!mod module on"],
            ["!mod staff moderation @Moderators", "That role can act on members"],
            ["!warn @Alex Posting invite links", "Case #12 is open, and Alex gets a DM"],
            [
                "!mod warn-limit 3 30 1h",
                "Three warnings in 30 days bring a one hour timeout, once automod is set to enforce",
            ],
        ],
        click: ["Protect", "Moderation"],
        know: [
            [
                "The member hears why",
                "A warning, timeout, kick or ban sends a DM with the server, the case number and the reason. With appeals on, the member can answer it in private",
            ],
            [
                "Rank is checked first",
                "NeonFlux refuses to act on itself, the server owner, Administrators and anyone who does not rank below the moderator and NeonFlux",
            ],
            [
                "Records stay with staff",
                "Case details answer only in a staff channel. Asked anywhere else, they go to the sender by DM",
            ],
        ],
        f: [
            "Staff can ban, time out or purge through the bot without holding the Fluxer permission, up to a limit per person",
            "Members report a message by replying with !report. The command disappears, and staff settle the report with one reaction",
            "!warn, !mute, !kick and !ban as a reply act on the author of that message, and the case links it",
            "A ban can end by itself, from one minute to two years later",
            "A voided warning stops counting, and automod warnings count toward the same limit",
            "Edited and deleted messages, joins and role changes go to the log channels staff pick",
            "Cases are kept until the owner erases them, or for the days staff set",
        ],
        links: [
            ["/docs/features/reports/", "Member reports guide"],
            ["/docs/features/staff-rights/", "Bot-only staff rights guide"],
            ["/docs/features/logs/", "Logs guide"],
        ],
        source: "projects/bot/src/moderation.ts",
        tests: "projects/bot/tests/moderation.test.ts",
    },
    {
        k: "auto",
        n: "Automod",
        h: "Automod for Fluxer",
        title: "Fluxer automod bot for spam and scam links",
        intro: "As a Fluxer automod bot, NeonFlux deletes messages, warns or times out when a rule catches spam, scam links or blocked words. At first it only records, so staff see what it would have done",
        area: "protect",
        l: "Catches spam, scam links and banned words",
        desc: "Fluxer automod that stops spam, mention floods, scam links, raid waves and blocked words, and can watch first before it acts",
        d: "automod",
        say: "Scams stop at the shield",
        type: [
            ['!automod create links domains delete "spam.example"', "A rule that deletes links to that site"],
            ["!automod module on", "Automod is on, watch only, so it only records"],
            ["!mod list", "Lists the cases, with what the rules would have caught"],
            ["!automod mode enforce", "From now on the rules act"],
        ],
        click: ["Protect", "Moderation"],
        know: [
            [
                "It starts on watch only",
                "Every catch is logged as a case marked watch only, and nobody is touched. Staff switch to enforce once the rules catch the right messages",
            ],
            [
                "Tricks are stripped out",
                "Invisible characters and text direction tricks are removed before a rule compares words. Links are read as text and never opened",
            ],
            [
                "One message, one consequence",
                "A message gets at most one automatic action, even when several rules match it. The owner, Administrators, staff roles and exempt roles are always skipped",
            ],
        ],
        f: [
            "Twelve kinds of rule, from message floods to links that hide their real address",
            "A rule can log, delete, warn or time out, in some channels only or everywhere except a few",
            "Links that imitate well-known sites are caught without a list",
            "The same text from several accounts within seconds has a rule of its own",
            "New members can be kept from posting links, invites, files and forwarded messages at first",
            "Edited messages are checked again, and forwarded ones are read too",
            "Webhook and bot messages are left alone unless staff ask for them to be checked too",
        ],
        source: "projects/backend/convex/protection.ts",
        tests: "projects/backend/tests/moderation.test.ts",
    },
    {
        k: "guard",
        n: "Protection",
        h: "Raid protection for Fluxer",
        title: "Fluxer anti-nuke and anti-raid bot",
        intro: "NeonFlux protects a Fluxer server from nukes and raids. It takes dangerous roles from an account that bans or deletes in a burst, and one command stops posting across the server",
        area: "protect",
        l: "Anti-nuke, lockdown and jail, for when an account goes bad",
        desc: "A Fluxer bot that takes dangerous roles from an account in a burst of bans or deletions, locks the server in a raid and undoes it later",
        d: "protection",
        say: "A hijacked account runs out of power",
        docs: [
            ["anti-nuke", "Anti-nuke guide"],
            ["lockdown", "Lockdown guide"],
            ["jail", "Jail guide"],
            ["security-alerts", "Security alerts guide"],
        ],
        type: [
            ["!antinuke module on", "Bursts of deletions and bans are recorded, watch only"],
            ["!antinuke mode enforce", "The account loses its dangerous roles"],
            ["!lockdown on Raid in progress", "The everyone role stops posting in every public channel"],
            ["!jail setup", "Makes the jail role and its channel"],
            ["!jail @Alex 1d", "Alex keeps one channel for a day"],
        ],
        click: ["Protect", "Raid protection"],
        know: [
            [
                "It says what it cannot stop",
                "The server owner, accounts ranked at or above NeonFlux and trusted accounts only raise an alert. A slow burn by a person is reported, not stopped",
            ],
            [
                "What it takes, it gives back",
                "Roles that were taken, channels that were locked and the roles of a jailed member are remembered. Undoing gives back exactly those",
            ],
            [
                "New accounts get a second look",
                "Join checks can flag, time out or jail accounts that are very new, marked as spammers or named like someone just banned. They start off, and at first only record",
            ],
        ],
        f: [
            "Limits start at ten bans or five deleted channels within 30 seconds, and staff can change them",
            "Two accounts that work together count together",
            "Anti-nuke may start the lockdown when stopping one account is not enough",
            "A lockdown can pause invites too, and leaves staff-only and exempt channels alone",
            "A jailed member who leaves and rejoins goes straight back to jail",
            "Alerts name unknown bots and webhooks, risky permissions and names that copy the staff",
            "Whoever writes in a trap channel can be timed out for 15 minutes",
        ],
        source: "projects/bot/src/antinuke-detector.ts",
        tests: "projects/bot/tests/antinuke-detector.test.ts",
    },
    {
        k: "roles",
        n: "Roles",
        h: "Reaction roles for Fluxer",
        title: "Fluxer reaction roles and autorole bot",
        intro: "NeonFlux gives out reaction roles and autoroles on Fluxer. Members react to a message or pick on the website, and staff can give a role that ends by itself",
        area: "welcome",
        l: "Members pick their own roles, on the website or by reacting in chat",
        desc: "A Fluxer bot for reaction roles, roles on joining and roles that end by themselves. Members can also pick their roles on a website",
        d: "roles",
        say: "Pick a tag, wear the role",
        type: [
            ['!roles post #roles exclusive "Pick a color" 🔵 @Blue 🟢 @Green', "A panel to react to, one choice each"],
            ['!rolepicker menu add region single "Where from?"', "A menu on the website, one choice each"],
            [
                "!rolepicker menu role add region @Europe @Asia",
                "Puts the roles in that menu, which opens with !rolepicker on",
            ],
            ["!temprole add @Mia @Winner 7d", "A role that ends by itself after a week"],
        ],
        click: ["Welcome", "Roles"],
        know: [
            [
                "Staff roles are out of reach",
                "NeonFlux hands out only roles with ordinary permissions that rank below its own. Privileged and staff roles are refused",
            ],
            [
                "It takes back only what it gave",
                "A role is removed only when NeonFlux added it during the current stay and no other feature still needs it",
            ],
            [
                "Five ways, one rulebook",
                "Reaction panels, the web picker, roles on joining, reserved roles and timed roles share the same checks, and none gives a role before staff set it up",
            ],
        ],
        f: [
            "A menu or a panel allows one choice or many",
            "A panel holds up to 20 emojis, and the website menus up to 1,000 roles together",
            "A reaction can ask for another role first, or be closed to members who hold one",
            "A role can be reserved for someone who has not joined yet",
            "Roles on joining wait until verification is done, and !autorole catchup gives them to members who were there before",
            "A timed role waits for a member who left, and comes back if they rejoin before it ends",
        ],
        links: [
            ["/docs/features/roles/#role-picker", "Role picker setup"],
            ["/docs/features/roles/#reaction-role-panels", "Reaction panel setup"],
        ],
        source: "projects/bot/src/roles.ts",
        tests: "projects/bot/tests/roles.test.ts",
    },
    {
        k: "ver",
        n: "Verification",
        h: "Verification for Fluxer",
        title: "Fluxer verification bot with rules check",
        intro: "NeonFlux works as a Fluxer verification bot. New members react to the rules, pass a short check in the browser and get the role that opens the server",
        area: "welcome",
        l: "New members pass a check before they get in",
        desc: "Fluxer member verification with a rules message, a short visual check in the browser and a way in through the staff",
        d: "verification",
        say: "The rules first, then the door opens",
        type: [
            ['!verify set #rules @Member ✅ "Read the rules and react"', "Posts the rules and turns the check on"],
            ["!verify", "Gives a member a new link to the check, or says what is left"],
            ["!verify status", "Shows whether the role arrived"],
            ["!verify cloudflare on", "Asks Cloudflare too, where the bot's host set that up"],
            ["!verify review <reference>", "Lets in a member who cannot do the web check"],
        ],
        click: ["Welcome", "Verification"],
        know: [
            [
                "The rules come first",
                "A member reacts to the rules and gets a private link to the check. Other member features wait until both are done",
            ],
            [
                "The check takes seconds",
                "The member signs in, presses Start and keeps a spark inside a wandering whirl of dots for about twelve seconds. There are three tries, and the next link comes five minutes later",
            ],
            [
                "Nobody is locked out by motion",
                "The page has a way to let the staff decide instead. It gives the member a reference, and an Administrator lets them in with it",
            ],
        ],
        f: [
            "The private link lasts ten minutes and works for one account",
            "The web check is experimental and does not stop every script",
            "Cloudflare can check the browser too, which is recommended and starts off",
            "After staff post changed rules, every member accepts the new text",
            "An Administrator can take the access role back at any time",
        ],
        source: "projects/bot/src/verification.ts",
        tests: "projects/bot/tests/verification.test.ts",
    },
    {
        k: "wel",
        n: "Welcome",
        h: "Welcome messages for Fluxer",
        title: "Fluxer welcome bot for channels and DMs",
        intro: "NeonFlux welcomes people to a Fluxer server in a channel or by DM, says goodbye when they leave and can show newcomers a short checklist",
        area: "welcome",
        l: "Greet people, say goodbye and show newcomers where to start",
        desc: "A Fluxer welcome bot that greets new members in a channel or by DM, says goodbye when they leave and shows newcomers a short checklist",
        d: "welcome",
        say: "Nobody walks into silence",
        type: [
            ["!welcome set #welcome Hi {user.mention}, welcome to {server.name}", "The next person is greeted there"],
            ["!welcome preview", "Shows staff a sample with their own name"],
            ["!welcome dm set Hi {user.name}, thanks for joining", "The same by DM"],
            ["!onboarding add rules", "The first step of the newcomer checklist"],
        ],
        click: ["Welcome", "Greetings"],
        know: [
            [
                "Three greetings, one text each",
                "A channel welcome, a private DM and a goodbye each follow their own template. Editing the template changes the next greeting",
            ],
            [
                "It can wait for the rules",
                "A greeting goes out right after joining, or only once the member has accepted the rules",
            ],
            [
                "The checklist ticks itself",
                "Up to five steps ride along with the greeting. Accepting the rules or picking a role ticks its step, a channel to visit needs no tick, and a role can wait at the end",
            ],
        ],
        f: [
            "The text can use the member's name, a mention and the server's name, or be a saved message with an embed",
            "Turning greetings on does not greet people who are already there, and bots are never greeted",
            "A bot that was offline greets nobody late, only joins of the last 15 minutes",
            "Members who join while the server is on alert are not greeted, and at most ten greetings go out a minute unless staff change that",
            "!goodbye set #departures {user.name} left says goodbye the same way",
            "!onboarding shows members what is left on their checklist",
        ],
        links: [["/docs/features/welcome/#newcomer-checklist", "Newcomer checklist setup"]],
        source: "projects/bot/src/welcome.ts",
        tests: "projects/bot/tests/welcome.test.ts",
    },
    {
        k: "tic",
        n: "Tickets",
        h: "Tickets for Fluxer",
        title: "Fluxer ticket bot with transcripts",
        intro: "NeonFlux is also a Fluxer ticket bot. A member answers a few questions by DM and gets a private channel with staff, and closing it saves a transcript",
        area: "talk",
        l: "Members ask staff for help in private",
        desc: "A Fluxer ticket bot that asks its questions by DM, opens a private channel with staff and saves a transcript when the ticket is closed",
        d: "tickets",
        say: "Help that stays private",
        type: [
            ["!ticket category create help private none @Support", "A private kind of ticket, answered by that role"],
            ["!ticket question help add What is the problem?", "Asked in the member's DM first"],
            ["!ticket module on"],
            ["!ticket panel help #get-help", "Members open one with a reaction"],
        ],
        click: ["Talk", "Support"],
        know: [
            [
                "Questions happen in the DM",
                "The server only sees that a ticket was started. The member answers in private, checks who will read it and then sends it",
            ],
            [
                "Staff work in one channel",
                "The ticket has its own channel for the member and the support role. Staff claim it, set a priority and post saved replies there. Their notes stay out of it, where the member never sees them",
            ],
            [
                "Closing keeps a record",
                "Staff or the member close it. The member can no longer write, a transcript is saved, and reopening gives the channel back",
            ],
        ],
        f: [
            "Each category has its own support roles and up to 25 questions",
            "A transcript can be downloaded as a text file",
            "Transcripts and answers are kept for 30 days after closing, or the days staff set, up to a year",
            "A member can have three open tickets at a time",
            "Staff can let up to 10 more members into a private ticket",
            "Support roles are separate from moderation roles",
            "One command turns a help desk post into a ticket, with the post linked",
            "A jailed member can still open a private ticket",
        ],
        source: "projects/bot/src/tickets.ts",
        tests: "projects/bot/tests/tickets.test.ts",
    },
    {
        k: "help",
        n: "Help desk",
        h: "Help desk for Fluxer",
        title: "Fluxer help desk and suggestion bot",
        intro: "NeonFlux keeps a Fluxer help forum in order. It greets each new post, posts saved answers and lets members vote on ideas",
        area: "talk",
        l: "A forum with saved answers, and ideas members can vote on",
        desc: "Fluxer forum help desk with automatic post greetings, saved staff answers, solved tags, thread limit warnings and member suggestions with votes",
        d: "help-desk",
        say: "The same question, answered in seconds",
        type: [
            ["!helpdesk forum add #help", "Each new post there gets a greeting"],
            ['!answer set rules "Server rules" "Please read #rules first"'],
            ["!answer rules", "Posts it in the open help post"],
            ["!solved", "The author or staff close the post"],
        ],
        click: ["Talk", "Support"],
        know: [
            [
                "Quiet posts get a nudge",
                "When nobody answered for a day, the author gets one reminder to add details. Staff choose the hours, and there is never a second one",
            ],
            [
                "Hard cases move to a ticket",
                "Staff turn a forum post into a private ticket with one command, and the ticket links back to the post",
            ],
            [
                "Ideas get a number and an answer",
                "!suggest posts an idea as a numbered card to vote on. Staff mark it planned, completed or declined, and the author gets a DM with the reason",
            ],
        ],
        f: [
            "Up to ten forums and 50 saved answers",
            "Any message reopens a solved post",
            "Staff are warned at 900 active threads, before Fluxer's limit of 1,000 stops new posts",
            "In a forum, a member's own post becomes a suggestion with a vote card",
            "The solved tag is created when NeonFlux may manage the forum",
            "Votes stay open while an idea is planned, and close when it is completed or declined",
        ],
        links: [["/docs/features/suggestions/", "Suggestions guide"]],
        source: "projects/bot/src/helpdesk-management.ts",
        tests: "projects/bot/tests/helpdesk.test.ts",
    },
    {
        k: "lev",
        n: "Levels",
        h: "Levels for Fluxer",
        title: "Fluxer leveling bot with XP and role rewards",
        intro: "NeonFlux is a Fluxer leveling bot too. Members earn XP for messages, and for calls once staff turn that on, and can get a role at the levels staff pick",
        area: "play",
        l: "Members earn levels by taking part, and roles at levels staff pick",
        desc: "A Fluxer leveling bot with XP for messages and calls, a rank command, a server leaderboard and roles that members get at chosen levels",
        d: "leveling",
        say: "Talking counts for something",
        type: [
            ["!level module on", "Messages earn 15 XP, once a minute"],
            ["!level map 5 @Regular", "Level 5 brings that role"],
            ["!level voice 10", "Five minutes in a call are worth 10 XP"],
            ["!level announce here", "Level-ups are posted in this channel, and notify nobody"],
            ["!rank", "Any member sees their level, XP and rank"],
        ],
        click: ["Play", "Levels"],
        know: [
            [
                "Spam earns nothing",
                "A member earns once a minute. Commands, edits, bot messages and the same text sent again within ten minutes are worth zero XP",
            ],
            [
                "The words are not kept",
                "Leveling stores scores and counts. Message text, names and pictures are never saved",
            ],
            [
                "Rewards stack or replace",
                "Members keep every reward role, or only the highest one. Switching between the two updates everyone",
            ],
        ],
        f: [
            "Level 10 needs 10,000 XP, and the top is level 1,000",
            "Staff set the XP per message and the wait, from 15 seconds to an hour",
            "XP can be limited to some channels, or switched off for channels and roles",
            "A call counts while at least two people in it are neither muted nor deafened, up to 4 hours a day unless staff change that",
            "A member who leaves and returns keeps their XP",
            "!leaderboard lists everyone in the server, and members with the same XP share a rank",
            "The owner or an Administrator can start a new season, after a preview",
        ],
        source: "projects/bot/src/leveling.ts",
        tests: "projects/bot/tests/leveling.test.ts",
    },
    {
        k: "eve",
        n: "Events",
        h: "Events for Fluxer",
        title: "Fluxer event bot with RSVPs and reminders",
        intro: "NeonFlux runs events on a Fluxer server. Members answer a card with a reaction and see the time in their own time zone, and a reminder goes out before the start",
        area: "play",
        l: "Post an event, collect RSVPs and send reminders",
        desc: "Fluxer server events with cards in every reader's own time, RSVPs by reaction, waitlists, repeats, reminders, giveaways and opt-in birthdays",
        d: "events",
        say: "One card, and everyone knows when",
        type: [
            ['!event create gamenight #events "Game night"', "A draft only staff can see"],
            ["!event time gamenight 2030-06-01T20:00 Europe/Berlin 120", "The start, the time zone and the length"],
            ["!event capacity gamenight 20", "Seat 21 goes to the waitlist"],
            ["!event module on", "Events are on"],
            ["!event publish gamenight", "The card is posted, ready for replies"],
        ],
        click: ["Play", "Events"],
        know: [
            [
                "A reaction is a reply",
                "Members answer going, maybe or not going right on the card. It works in channels where they cannot write",
            ],
            [
                "Everyone reads their own time",
                "Staff set one time zone. Each member sees the date in theirs, including when clocks change",
            ],
            [
                "Plans can move",
                "A new time or a cancellation changes the card and sends a DM to everyone who said going or maybe",
            ],
        ],
        f: [
            "Events can repeat every day or every week, and one date can move on its own",
            "The waitlist moves up by itself when a seat frees, and the member hears of it by DM",
            "Reminders are posted a day and an hour before and mention who is going, unless staff choose otherwise",
            "Each event can open its own discussion thread, which closes when the event is over",
            "!giveaway draws winners from the reactions on a card and tells them by DM",
            "Birthday posts are opt-in and never show an age",
        ],
        links: [
            ["/docs/features/giveaways/", "Giveaways guide"],
            ["/docs/features/birthdays/", "Birthdays guide"],
        ],
        source: "projects/bot/src/event-management.ts",
        tests: "projects/bot/tests/event-management.test.ts",
    },
    {
        k: "pro",
        n: "Profiles",
        h: "Member profiles for Fluxer",
        title: "Member profiles and showcases for Fluxer",
        intro: "NeonFlux gives Fluxer members a profile. They write it and show what they made on the website, and it can be looked up in chat",
        area: "play",
        l: "A page for each member, and a place to show what they made",
        desc: "Member profiles and project showcases for Fluxer servers, written on the website and checked by automod, with boards for popular messages",
        d: "profiles",
        say: "A name with something behind it",
        type: [
            ["!profile on", "Members can write a profile on the website"],
            ["!profile @Ana", "Shows Ana's bio, links and level"],
            ["!showcase channel #showcase", "Where showcases are posted"],
            ["!showcase on", "Members can post what they made"],
        ],
        click: ["Play", "Profiles"],
        know: [
            [
                "Members do the writing",
                "A bio, up to three links and an accent color are edited on the website. No commands to learn",
            ],
            [
                "Automod reads it first",
                "Profile and showcase text has to pass the server's word, link and invite rules before anyone sees it, even while automod is on watch only",
            ],
            [
                "The post follows the edit",
                "Changing a showcase on the website changes the message in the channel, and deleting it deletes the message",
            ],
        ],
        f: [
            "The level and rank appear on the profile while leveling is on",
            "A showcase holds a title, a text of up to 1,000 characters and up to three links, and shows a linked image",
            "In a forum, each showcase becomes its own post",
            "Staff can limit how many showcases a member has and how often they post",
            "Allow and block lists decide who may take part",
            "A board such as a starboard reposts messages with enough reactions, and never shows one to people who could not read it",
        ],
        links: [["/docs/features/boards/", "Boards guide"]],
        source: "projects/bot/src/profile-management.ts",
        tests: "projects/backend/tests/profiles.test.ts",
    },
    {
        k: "msg",
        n: "Messages",
        h: "Messages and alerts for Fluxer",
        title: "Fluxer announcement and stream alert bot",
        intro: "NeonFlux posts announcements on a Fluxer server, now or on a schedule. It also announces YouTube videos and Twitch streams once the host connects them",
        area: "talk",
        l: "Announcements on schedule, plus YouTube, Twitch, Bluesky and free game alerts",
        desc: "Fluxer announcements from saved drafts, on a schedule, with YouTube, Twitch, Bluesky and free game alerts, sticky messages and custom commands",
        d: "messages",
        say: "Written now, posted on time",
        type: [
            ["!publish create news", "A draft, not posted yet"],
            ['!publish set news content "Season 3 starts Saturday"'],
            ["!publish send news #announcements"],
            [
                "!twitch add examplestreamer #live",
                "Posts when that streamer goes live, once the bot's host has connected Twitch",
            ],
        ],
        click: ["Talk", "Messages"],
        know: [
            [
                "Drafts first, then the channel",
                "A message is written, previewed and only then posted. A sent post can be corrected later from its draft",
            ],
            [
                "Schedules know the clock",
                "A post goes out once, daily or weekly at a local time. A schedule made in chat starts paused, and dates missed during a pause are never caught up",
            ],
            [
                "Nobody is pinged by accident",
                "Mentions in published posts notify no one, whatever a video title says. An alert can mention one role when staff choose it",
            ],
        ],
        f: [
            "One message holds up to 2,000 characters and an embed with 25 fields",
            "A server follows up to ten YouTube channels and ten Twitch streamers, and ten Bluesky accounts, X accounts and game stores together",
            "Games that are free to keep on Epic, Steam and GOG are announced with their deadline",
            "A link to X, TikTok, Instagram, Reddit or Bluesky that shows no preview gets one",
            "A sticky message stays at the bottom of a busy channel",
            "Custom commands and automatic replies answer in the server's own words",
        ],
        links: [
            ["/docs/features/stream-alerts/", "Stream alerts guide"],
            ["/docs/features/feeds/", "Bluesky and X guide"],
            ["/docs/features/free-games/", "Free games guide"],
            ["/docs/features/link-previews/", "Link previews guide"],
            ["/docs/features/sticky-messages/", "Sticky messages guide"],
            ["/docs/features/custom-responses/", "Custom commands guide"],
        ],
        source: "projects/bot/src/publishing.ts",
        tests: "projects/bot/tests/publishing.test.ts",
    },
    {
        k: "voi",
        n: "Voice",
        h: "Voice rooms for Fluxer",
        title: "Fluxer bot for temporary voice channels",
        intro: "NeonFlux makes temporary voice channels on Fluxer. A member joins one channel and gets a room of their own, which is deleted after everyone has left",
        area: "play",
        l: "Temporary voice rooms, and finding people to play with",
        desc: "A Fluxer bot that gives members their own temporary voice channel when they join one, lets them lock or limit it and deletes it when empty",
        d: "voice",
        say: "Join one channel, get a room",
        type: [
            ['!voice generator add "Join to create"', "The channel that makes rooms"],
            ["!voice lock", "Nobody new joins the sender's room"],
            ["!voice limit 5", "It holds five people at most"],
            ["!lfg Raid night 5 in 30m", "Looks for four more people, in the channel staff chose for groups"],
        ],
        click: ["Play", "Voice rooms"],
        know: [
            [
                "Rooms clean up after themselves",
                "A room is deleted 45 seconds after the last person leaves. NeonFlux deletes only rooms it made",
            ],
            [
                "The owner has the keys",
                "Whoever opened the room can lock, hide or limit it from chat, a reaction card or the website, rename it, and let in or block single members",
            ],
            [
                "A full group gets a room",
                "In looking for group, members join a card with a reaction. When every seat is taken, a private room opens for exactly those people, or five minutes before the time the group planned",
            ],
        ],
        f: [
            "Room names follow a pattern, such as Mia's room",
            "An existing voice channel can become the generator",
            "The owner can hand the room to someone in it, and anyone in it can claim it when the owner has left",
            "A server can have up to ten generators and 50 rooms at once",
            "Hiding a room keeps it out of the channel list for everyone who was not let in",
            "Members ranked above NeonFlux get a link, since Fluxer does not let bots move them",
        ],
        links: [["/docs/features/looking-for-group/", "Looking for group guide"]],
        source: "projects/bot/src/voice-worker.ts",
        tests: "projects/bot/tests/voice.test.ts",
    },
]

/**
 * The things in the box, in the order they come out. The first ones drift the furthest away. `size` is the longer side in
 * CSS pixels where a thing is as far away as the box, on a screen of ordinary height
 */
export const BOX = [
    ["auto", 128],
    ["tic", 132],
    ["wel", 122],
    ["msg", 126],
    ["eve", 122],
    ["roles", 122],
    ["lev", 124],
    ["ver", 116],
    ["voi", 122],
    ["mod", 124],
    ["guard", 104],
    ["pro", 112],
    ["help", 104],
].map(([k, size]) => ({ k, size }))

export const featureArea = (feature) => areaById(feature.area)
export const featurePath = (feature) => `/features/${feature.d}/`
export const featureOf = (key) => FE.find((feature) => feature.k === key)
/** A feature's guides as [address, label]. Most have one, and a feature that spans several names them */
export const featureDocs = (feature) =>
    feature.docs?.map(([slug, label]) => [`/docs/features/${slug}/`, label]) ?? [
        [`/docs/features/${feature.d}/`, `${feature.n} guide`],
    ]
export const featureSource = (feature) => [
    [`${repoUrl}/blob/main/${feature.source}`, `${feature.n} source code`],
    ...(feature.tests ? [[`${repoUrl}/blob/main/${feature.tests}`, `${feature.n} tests`]] : []),
]
export const featureTitle = (feature) => `${feature.title} | NeonFlux`
export const featureDescription = (feature) => feature.desc

export const homeTitle = "NeonFlux: Open-source Fluxer bot you host yourself"
export const homeDescription =
    "NeonFlux is a free, open-source Fluxer bot for moderation, tickets, roles, welcome messages, levels and events. Everyone runs their own copy"
