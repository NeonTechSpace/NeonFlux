// The feature pages' facts. The page script draws them, and each page's title, description and first HTML come from here
export const FE = [
    {
        k: "mod",
        n: "Moderation",
        l: "Warn, time out, kick and ban, with a record of every case",
        f: [
            "Every action gets a case number, and !mod show brings it back",
            "Members get a DM when they're warned, timed out, kicked or banned",
            "Members can appeal",
            "A role you choose can read private cases on the website",
            "Keep cases as long as you choose, or until you erase them",
            "Jail a member, and give the same roles back when you release them",
        ],
        d: "moderation",
        e: 5,
        c: "moderation",
        cls: "slam",
    },
    {
        k: "auto",
        n: "Automod",
        l: "Catches spam, scam links and banned words",
        f: [
            "Rules for spam, mass mentions, scam links and banned words",
            "Paste in long lists of words and patterns",
            "Try rules in dry run first, where they only log",
            "Stricter safety levels for when a raid hits",
        ],
        d: "automod",
        e: 0,
    },
    {
        k: "guard",
        n: "Protection",
        l: "Anti-nuke, server-wide lockdown and jail, for when an account goes bad",
        f: [
            "Anti-nuke spots one account deleting channels or banning people in a burst, and can take its roles",
            "It starts in dry run, where it only records and alerts",
            "It can only alert about the owner and anyone ranked at or above the bot, and a slow burn is reported, not stopped",
            "Lockdown stops posting across the server at once, then gives each channel back what it had",
            "Jail takes a member's roles and leaves one channel, and release gives the same roles back",
        ],
        d: "protection",
        docs: [
            ["anti-nuke", "Anti-nuke commands"],
            ["lockdown", "Lockdown commands"],
            ["jail", "Jail commands"],
        ],
        notInBox: true,
    },
    {
        k: "roles",
        n: "Roles",
        l: "Members pick their own roles, on the website or by reacting in chat",
        f: [
            "Separate menus, each pick-one or pick-many",
            "Choose which roles and members can use it",
            "Staff roles can't be picked",
        ],
        d: "roles",
        e: 3,
        c: "role-picker",
    },
    {
        k: "ver",
        n: "Verification",
        l: "New members pass a check before they get in",
        f: [
            "A browser check and a moving puzzle",
            "Staff can step in for anyone who can't use motion",
            "Or have people react to the rules",
        ],
        d: "verification",
        e: 2,
    },
    {
        k: "wel",
        n: "Welcome",
        l: "Greet people, say goodbye and show newcomers where to start",
        f: ["A short checklist for newcomers", "Newcomer roles given automatically"],
        d: "welcome",
        e: 1,
    },
    {
        k: "tic",
        n: "Tickets",
        l: "Members ask staff for help in private",
        f: [
            "Your own questions when a ticket opens",
            "You choose which roles handle support",
            "Saved replies staff can send",
            "You choose how long tickets are kept",
        ],
        d: "tickets",
        e: 4,
    },
    {
        k: "help",
        n: "Help desk",
        l: "A forum with saved answers, and ideas members can vote on",
        f: [
            "Saved answers, posted with !answer",
            "The author or staff close a post with !solved, and the solved tag is created automatically",
            "Suggestions in text, forum and media channels, including native forum posts",
        ],
        d: "help-desk",
        e: 7,
    },
    {
        k: "lev",
        n: "Levels",
        l: "Members earn levels by chatting, and roles at levels you set",
        f: ["A leaderboard and !rank", "Stack earlier reward roles or replace them with the highest earned rank"],
        d: "leveling",
        e: 11,
    },
    {
        k: "eve",
        n: "Events",
        l: "Post an event, collect RSVPs and send reminders",
        f: ["Members RSVP by reacting on the event card or in chat", "Birthdays and anniversaries too"],
        d: "events",
        e: 8,
    },
    {
        k: "pro",
        n: "Profiles",
        l: "A page for each member, and a place to show what they made",
        f: ["Members write their own on the website", "Showcases post to text, announcement, forum or media channels"],
        d: "profiles",
        e: 12,
    },
    {
        k: "msg",
        n: "Messages",
        l: "Announcements on schedule, plus YouTube, Twitch and Bluesky alerts",
        f: [
            "Alerts when a streamer goes live, a video goes up or a Bluesky account posts",
            "Sticky messages, custom replies and cleanup",
        ],
        d: "messages",
        e: 6,
    },
    {
        k: "voi",
        n: "Voice",
        l: "Temporary voice rooms, and finding people to play with",
        f: [
            "Join one channel and get your own room, from a new generator or an existing voice channel",
            "Name rooms with a pattern, like Mia's room",
            "Lock a room, hide it or change its limit from chat, a reaction card or a web page",
            "Post what you want to play and others join with a reaction or command",
        ],
        d: "voice",
        e: 9,
    },
]

// The opening box on the homepage draws exactly these. Its shader and picture sheet are made for this many
export const BOX = FE.filter((feature) => !feature.notInBox)

export const FEATURE_ART = {
    mod: "/art/b-38-moderation-gavel.webp",
    auto: "/art/b-15-guard-shield.webp",
    guard: "/art/b-25-errors-beacon.webp",
    roles: "/art/b-51-roles-tags.webp",
    ver: "/art/b-36-permission-lock.webp",
    wel: "/art/b-34-welcome-door.webp",
    tic: "/art/b-39-support-lifebuoy.webp",
    help: "/art/b-18-api-book.webp",
    lev: "/art/b-46-levels-trophy.webp",
    eve: "/art/b-13-events-bell.webp",
    pro: "/art/b-35-member-badge.webp",
    msg: "/art/b-32-announce-megaphone.webp",
    voi: "/art/b-42-music-headphones.webp",
}

export const FEATURE_MENU_HINT = {
    mod: "Warnings, timeouts, bans and cases",
    auto: "Spam, scam links and banned words",
    guard: "Anti-nuke, lockdown and jail",
    roles: "Members pick their own",
    ver: "A check before members get in",
    wel: "Greetings and a newcomer checklist",
    tic: "Private help from staff",
    help: "Saved answers and member ideas",
    lev: "Levels and reward roles",
    eve: "RSVPs and reminders",
    pro: "A page for each member",
    msg: "Scheduled posts and live alerts",
    voi: "Temporary rooms for groups",
}

export const homeHero = {
    claim: 'Most bots just say "trust me"',
    sub: "They are sealed shut with secret rules, paywalls and zero proof they work as promised",
}

export const homeFaqs = [
    {
        question: "Can I invite this bot to my server?",
        answer: "No hosted public invite is offered. NeonFlux is built to self-host: run your own copy for one community or as a multi-server bot",
    },
    {
        question: "What does it cost?",
        answer: "The code is free under Apache 2.0. You only pay for wherever you choose to run it",
    },
    {
        question: "What do I need to run it?",
        answer: "Node, pnpm, a Fluxer bot account and a Convex deployment for the backend, either on Convex Cloud or self-hosted",
    },
    {
        question: "Why Convex for the backend?",
        answer: "Convex gives the dashboard instant live updates and reliable state for best-in-class UX, with open-source SDKs and a source-available, self-hostable backend (FSL-1.1-Apache-2.0, converting to Apache 2.0 after two years) so you are never locked into a closed platform",
    },
    {
        question: "Are there slash commands?",
        answer: "Fluxer doesn't let bots register them yet, so commands start with a prefix you can change",
    },
    {
        question: "Do I have to use chat commands?",
        answer: "No. The dashboard has the settings too, and changes from either place show in the same audit log",
    },
    {
        question: "What does it keep about members?",
        answer: "Things like levels, warnings and RSVPs. In a DM with the bot, any member can see and export it and delete most of it",
    },
]

export const homeTitle = "NeonFlux: The open-source Fluxer bot you can own"
export const homeDescription =
    "An open-source Fluxer bot you can host for yourself or for others, with moderation, roles, tickets, welcome messages, leveling and events"

export const featurePath = (feature) => `/features/${feature.d}/`
// A feature's docs links as [address, label]. Most have one page, and a feature that spans several names them
export const featureDocs = (feature) =>
    feature.docs?.map(([slug, label]) => [`/docs/features/${slug}/`, label]) ?? [
        [`/docs/features/${feature.d}/`, "All the commands for this"],
    ]
const repoUrl = "https://github.com/NeonTechSpace/NeonFlux"
// Extra docs and source links shown alongside featureDocs on feature pages
export const featureExtraLinks = (feature) => {
    if (feature.k === "mod")
        return [
            [`${repoUrl}/blob/main/projects/bot/src/moderation.ts`, "Read the code"],
            [`${repoUrl}/blob/main/projects/bot/tests/moderation.test.ts`, "Read the tests"],
        ]
    if (feature.k === "roles")
        return [
            ["/docs/features/roles/#role-picker", "How the picker works"],
            ["/docs/features/roles/#reaction-role-panels", "How reaction panels work"],
        ]
    return [[`${repoUrl}/tree/main/projects/bot/src`, "Read the code"]]
}
export const featureTitle = (feature) => `${feature.n} for Fluxer servers | NeonFlux`
export const featureDescription = (feature) =>
    `${feature.l}. Part of NeonFlux, an open-source Fluxer bot you can host yourself`
