// The five areas the dashboard, the homepage, the feature pages and the docs all sort by, with the same names and colors.
// Every feature guide sits in exactly one area, in reading order
export const AREAS = [
    {
        id: "protect",
        name: "Protect",
        color: "#7aa5ff",
        rgb: "122 165 255",
        line: "Stop spam, scams and raids, and see what happened",
        guides: [
            ["moderation", "Moderation", "Warn, time out, kick and ban, with a numbered case each time"],
            ["reports", "Member reports", "Members flag a message to staff without anyone seeing"],
            ["automod", "Automod", "Catches spam, scam links and blocked words"],
            ["anti-nuke", "Anti-nuke", "Stops one account from wrecking the server"],
            ["lockdown", "Lockdown", "Stops posting in every public channel at once, and undoes it later"],
            ["jail", "Jail", "One member, one channel, and the same roles back on release"],
            [
                "security-alerts",
                "Security alerts",
                "Flags unknown bots, webhooks, risky permissions and lookalike names",
            ],
            ["staff-rights", "Bot-only staff rights", "Staff act through the bot without the permission, with limits"],
            ["logs", "Logs", "Joins, edits, deletions, role changes and every change to the bot"],
            ["cleanup", "Cleanup", "Deletes messages past the age staff set, never pinned ones"],
        ],
    },
    {
        id: "welcome",
        name: "Welcome",
        color: "#be94ff",
        rgb: "190 148 255",
        line: "Greet people, check them in and hand out roles",
        guides: [
            ["welcome", "Welcome", "Greetings, goodbyes and a newcomer checklist"],
            ["verification", "Verification", "Members accept the rules and pass a web check before they get in"],
            ["roles", "Roles", "By reaction, on a web page, on joining or for a while"],
        ],
    },
    {
        id: "talk",
        name: "Talk",
        color: "#42dcc8",
        rgb: "66 220 200",
        line: "Announcements, alerts, answers and private help",
        guides: [
            ["tickets", "Tickets", "A private channel between a member and support, with a transcript"],
            ["help-desk", "Help desk", "Saved answers and solved posts in a forum"],
            ["suggestions", "Suggestions", "Ideas members vote on"],
            ["messages", "Messages", "Drafts, embeds and scheduled posts"],
            [
                "sticky-messages",
                "Sticky messages",
                "One message that stays at the bottom, a dashboard link and the member list order",
            ],
            [
                "custom-responses",
                "Custom commands",
                "Commands and replies in the server's own words, and an away status",
            ],
            ["link-previews", "Link previews", "Shows the post behind a link that shows nothing"],
            ["command-rules", "Command rules", "Where a command works, and who may use it"],
            ["stream-alerts", "Stream alerts", "New YouTube videos and Twitch streams"],
            ["free-games", "Free games", "Games that are free to keep on Epic, Steam and GOG"],
            ["feeds", "Bluesky and X", "Posts from accounts the server follows. X needs the host's paid key"],
        ],
    },
    {
        id: "play",
        name: "Play",
        color: "#ff66b3",
        rgb: "255 102 179",
        line: "Levels, events, voice rooms and other reasons to come back",
        guides: [
            ["leveling", "Levels", "XP for messages and calls, and roles at levels staff pick"],
            ["events", "Events", "Cards with RSVPs, seats and reminders"],
            ["voice", "Voice rooms", "A room for whoever joins, gone when empty"],
            ["looking-for-group", "Looking for group", "Fill a group, get a private voice room"],
            ["giveaways", "Giveaways", "Members enter by reacting, and winners get a DM"],
            ["profiles", "Profiles and showcases", "A page for each member and what they made"],
            ["birthdays", "Birthdays", "Opt-in posts for birthdays and join days, with no age"],
            ["boards", "Boards", "Reposts messages that collect enough stars or another reaction"],
            ["counters", "Counters", "A channel named with the number of members or of one role"],
            ["reminders", "Reminders", "A DM at the time a member picks"],
        ],
    },
    {
        id: "run",
        name: "Run",
        color: "#f5b962",
        rgb: "245 185 98",
        line: "The bot itself, the server's data and its history",
        guides: [
            ["structure-editor", "Channel order", "Rename and reorder channels on the website"],
            ["analytics", "Statistics", "Counts only, never who did what"],
            [
                "backup",
                "Backups",
                "An encrypted file, a preview before restoring, and settings copied to another server",
            ],
            ["your-data", "Your data", "See it, download it or delete it, by DM"],
            ["mcp", "AI access", "Lets an AI assistant read or change settings"],
        ],
    },
]

/** What the menu and the footer list for the last area, which has guides and no feature pages */
export const RUN_LINKS = ["analytics", "backup", "your-data"].map((slug) => [
    `/docs/features/${slug}/`,
    AREAS.at(-1).guides.find(([guide]) => guide === slug)[1],
])

/** The area a feature guide belongs to, from its address such as "tickets" */
export const areaOfGuide = (guide) => AREAS.find((area) => area.guides.some(([slug]) => slug === guide))
export const areaById = (id) => AREAS.find((area) => area.id === id)
/** The two custom properties every area-colored block reads */
export const areaStyle = (area) => (area ? `--c:${area.color};--c-rgb:${area.rgb}` : undefined)
