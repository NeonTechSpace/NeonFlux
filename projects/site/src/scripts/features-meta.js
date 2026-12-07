// Lightweight feature metadata and shared helpers kept in the initial bundle without feature page essays
export const FE_META = [
    {
        k: "mod",
        n: "Moderation",
        l: "Warn, time out, kick and ban, with a record of every case",
        desc: "Moderation for Fluxer servers with numbered cases, automatic DM notices, warning limits, member appeals and configurable retention",
        d: "moderation",
        e: 5,
        c: "moderation",
        cls: "slam",
        sourcePath: "projects/bot/src/moderation.ts",
    },
    {
        k: "auto",
        n: "Automod",
        l: "Catches spam, scam links and banned words",
        desc: "Fluxer automod that stops spam, mention floods, scam links, raid waves and blocked words, with dry-run testing before enforcement",
        d: "automod",
        e: 0,
        sourcePath: "projects/bot/src/protections.ts",
    },
    {
        k: "guard",
        n: "Protection",
        l: "Anti-nuke, server-wide lockdown and jail, for when an account goes bad",
        desc: "Server protection for Fluxer with anti-nuke burst detection, reversible server-wide lockdown and isolated member jail with role restore",
        d: "protection",
        docs: [
            ["anti-nuke", "Anti-nuke commands and setup"],
            ["lockdown", "Lockdown commands and setup"],
            ["jail", "Jail commands and setup"],
        ],
        notInBox: true,
        sourcePath: "projects/bot/src/antinuke-detector.ts",
    },
    {
        k: "roles",
        n: "Roles",
        l: "Members pick their own roles, on the website or by reacting in chat",
        desc: "Self-assignable Fluxer roles through web picker menus, chat reaction panels, join autoroles, user reservations and timed grants",
        d: "roles",
        e: 3,
        c: "role-picker",
        sourcePath: "projects/bot/src/roles.ts",
    },
    {
        k: "ver",
        n: "Verification",
        l: "New members pass a check before they get in",
        desc: "Fluxer member verification with rules reaction gates, optional browser spark challenge, staff assistance references and role reconciliation",
        d: "verification",
        e: 2,
        sourcePath: "projects/bot/src/verification.ts",
    },
    {
        k: "wel",
        n: "Welcome",
        l: "Greet people, say goodbye and show newcomers where to start",
        desc: "Template-based Fluxer welcome messages, private DM greetings, departure notices and guided newcomer checklists with completion roles",
        d: "welcome",
        e: 1,
        sourcePath: "projects/bot/src/welcome.ts",
    },
    {
        k: "tic",
        n: "Tickets",
        l: "Members ask staff for help in private",
        desc: "Private Fluxer support tickets with DM intake questions, per-category staff roles, saved replies, private notes and transcripts",
        d: "tickets",
        e: 4,
        sourcePath: "projects/bot/src/tickets.ts",
    },
    {
        k: "help",
        n: "Help desk",
        l: "A forum with saved answers, and ideas members can vote on",
        desc: "Fluxer forum help desk with automatic post greetings, saved staff answers, solved tags, thread limit warnings and member suggestions",
        d: "help-desk",
        e: 7,
        sourcePath: "projects/bot/src/helpdesk-management.ts",
    },
    {
        k: "lev",
        n: "Levels",
        l: "Members earn levels by chatting, and roles at levels you set",
        desc: "Chat-based Fluxer leveling with XP cooldowns, rank cards, server leaderboards, stack or replace reward roles and seasonal resets",
        d: "leveling",
        e: 11,
        sourcePath: "projects/bot/src/leveling.ts",
    },
    {
        k: "eve",
        n: "Events",
        l: "Post an event, collect RSVPs and send reminders",
        desc: "Fluxer server events with timezone-aware cards, reaction or chat RSVPs, waitlists, repeating dates, reminders and opt-in birthdays",
        d: "events",
        e: 8,
        sourcePath: "projects/bot/src/events.ts",
    },
    {
        k: "pro",
        n: "Profiles",
        l: "A page for each member, and a place to show what they made",
        desc: "Member profile cards and project showcases for Fluxer servers, edited on the web dashboard and screened by automod before posting",
        d: "profiles",
        e: 12,
        sourcePath: "projects/bot/src/profile-management.ts",
    },
    {
        k: "msg",
        n: "Messages",
        l: "Announcements on schedule, plus YouTube, Twitch and Bluesky alerts",
        desc: "Fluxer publishing for saved drafts, scheduled announcements, YouTube and Twitch alerts, Bluesky feeds, sticky messages and cleanup",
        d: "messages",
        e: 6,
        sourcePath: "projects/bot/src/publishing.ts",
    },
    {
        k: "voi",
        n: "Voice",
        l: "Temporary voice rooms, and finding people to play with",
        desc: "Temporary Fluxer voice rooms from join-to-create generators, reaction and web room controls, auto-cleanup and looking-for-group lobbies",
        d: "voice",
        e: 9,
        sourcePath: "projects/bot/src/voice-management.ts",
    },
]

// The opening box on the homepage draws exactly these. Its shader and picture sheet are made for this many
export const BOX_META = FE_META.filter((feature) => !feature.notInBox)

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

// Natural dimensions of each feature art asset under public/art/
export const FEATURE_ART_SIZE = {
    mod: [360, 254],
    auto: [268, 360],
    guard: [279, 320],
    roles: [360, 355],
    ver: [261, 360],
    wel: [227, 360],
    tic: [346, 360],
    help: [276, 360],
    lev: [360, 309],
    eve: [304, 360],
    pro: [161, 360],
    msg: [360, 354],
    voi: [314, 360],
}

export const FEATURE_LIVE_ART = {
    tic: "39-support-lifebuoy",
    eve: "13-events-bell",
    msg: "32-announce-megaphone",
}

export const FEATURE_TINT = {
    mod: "#8b6cff",
    auto: "#4f8bff",
    guard: "#6c7cff",
    roles: "#b07fff",
    ver: "#3fb6ff",
    wel: "#9a7cff",
    tic: "#7c8cff",
    help: "#4f8bff",
    lev: "#b07fff",
    eve: "#6ea0ff",
    pro: "#4fc3e8",
    msg: "#7c6cff",
    voi: "#a06cff",
}

// Layered art pieces (all 420x420 under public/art/parts/) shared by SSR proof cards, feature heroes and demos
export const LIVE_ART = {
    "09-logs-scroll": [
        ["outline", null],
        ["bracket", null],
        ["paper", { y: 6, turn: 1.2, seconds: 5.9, around: [1100, 500] }],
        ["top-roll", null],
    ],
    "10-testing-flask": [
        ["outline", null],
        ["flask", null],
        ["water", { x: 8, turn: 1, seconds: 4.4, around: [1030, 1650] }],
        ["check", { y: -16, turn: 2.5, seconds: 5.3, around: [1025, 1220] }],
        ["glass", null],
        ["stopper", { y: -5, turn: 2, seconds: 6.1, around: [1024, 420] }],
    ],
    "04-toolbox": [
        ["outline", null],
        ["lid", { turn: -1.6, seconds: 7.3, around: [1200, 1000] }],
        ["box", null],
        ["wrench", { y: -8, turn: 5, seconds: 4.7, around: [950, 1120] }],
        ["vial", { y: -14, turn: -3.5, seconds: 5.9, around: [1300, 1200] }],
        ["front", null],
    ],
    "12-data-database": [
        ["outline", null],
        ["base", null],
        ["bottom", { y: 6, seconds: 6.3 }],
        ["third", { y: -7, seconds: 5.1 }],
        ["second", { y: 8, seconds: 7.2 }],
        ["top", { y: -9, seconds: 4.7 }],
        ["stars", { kind: "pulse", seconds: 3.1 }],
    ],
    "39-support-lifebuoy": [
        ["outline", null],
        ["ring", null],
        ["knot", { turn: 6, seconds: 4.9, around: [1034, 1650] }],
    ],
    "13-events-bell": [
        ["outline", null],
        ["bell", null],
        ["clapper", { turn: 9, seconds: 2.7, around: [966, 1344] }],
        ["rim", null],
        ["bolt", { y: -8, turn: 4, seconds: 3.9, around: [1487, 868] }],
    ],
    "32-announce-megaphone": [
        ["outline", null],
        ["waves", { kind: "pulse", seconds: 1.9 }],
        ["horn", null],
    ],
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

export const homeTitle = "NeonFlux: The open-source Fluxer bot you can own"
export const homeDescription =
    "An open-source Fluxer bot you can host for yourself or for others, with moderation, roles, tickets, welcome messages, leveling and events"

const repoUrl = "https://github.com/NeonTechSpace/NeonFlux"

export const PROOF_CARDS = [
    {
        art: "09-logs-scroll",
        title: "The code",
        body: "You can read every line on GitHub",
        label: "Open the code",
        href: `${repoUrl}/tree/main/projects/bot/src`,
    },
    {
        art: "10-testing-flask",
        title: "The tests",
        body: "Anyone can run the same checks the project runs",
        label: "How to run them",
        href: `${repoUrl}/blob/main/docs/CONTRIBUTING.md`,
    },
    {
        art: "04-toolbox",
        title: "The license",
        body: "Apache 2.0, so you can change any part and keep your changes to yourself",
        label: "Read Apache 2.0",
        href: `${repoUrl}/blob/main/LICENSE`,
    },
    {
        art: "12-data-database",
        title: "The export",
        body: "Export your server's data as a file other bots can load",
        label: "See export format",
        href: "/docs/features/backup/",
    },
]

export const featurePath = (feature) => `/features/${feature.d}/`
// A feature's docs links as [address, label]. Most have one page, and a feature that spans several names them
export const featureDocs = (feature) =>
    feature.docs?.map(([slug, label]) => [`/docs/features/${slug}/`, label]) ?? [
        [`/docs/features/${feature.d}/`, `${feature.n} commands and setup`],
    ]
// Extra docs and source links shown alongside featureDocs on feature pages
export const featureExtraLinks = (feature) => {
    if (feature.k === "mod")
        return [
            [`${repoUrl}/blob/main/projects/bot/src/moderation.ts`, "Inspect moderation source"],
            [`${repoUrl}/blob/main/projects/bot/tests/moderation.test.ts`, "Inspect moderation tests"],
        ]
    if (feature.k === "roles")
        return [
            ["/docs/features/roles/#role-picker", "How the role picker works"],
            ["/docs/features/roles/#reaction-role-panels", "How reaction role panels work"],
            [`${repoUrl}/blob/main/projects/bot/src/roles.ts`, "Inspect roles source"],
        ]
    const target = feature.sourcePath
        ? `${repoUrl}/blob/main/${feature.sourcePath}`
        : `${repoUrl}/tree/main/projects/bot/src`
    return [[target, `Inspect ${feature.n.toLowerCase()} source`]]
}
export const featureTitle = (feature) => `${feature.n} for Fluxer servers | NeonFlux`
export const featureDescription = (feature) => feature.desc

export const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")

export const art = (k) => FEATURE_ART[k]
export const artSize = (k) => {
    const [w, h] = FEATURE_ART_SIZE[k]
    return `width="${w}" height="${h}"`
}

export const lv = (n, cls, eager = false) => {
    const attrs = eager
        ? 'width="420" height="420" decoding="async"'
        : 'width="420" height="420" loading="lazy" decoding="async"'
    return `<div class="lv ${cls || ""}" aria-hidden="true">${LIVE_ART[n]
        .map(([name, m]) => {
            if (!m) return `<img src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
            if (m.kind === "pulse")
                return `<img data-m="pulse" style="--sec:${m.seconds}s" src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
            const a = m.around || [1024, 1024]
            return `<img data-m="sway" style="--sec:${m.seconds}s;--ox:${a[0] / 20.48}%;--oy:${a[1] / 20.48}%;--dx:${(m.x || 0) / 20.48}%;--dy:${(m.y || 0) / 20.48}%;--turn:${m.turn || 0}deg" src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
        })
        .join("")}</div>`
}
