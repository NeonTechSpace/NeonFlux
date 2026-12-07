// The feature pages' facts. The page script draws them, and each page's title, description and first HTML come from here
import {
    FE_META,
    FEATURE_ART,
    FEATURE_ART_SIZE,
    FEATURE_LIVE_ART,
    FEATURE_MENU_HINT,
    FEATURE_TINT,
    LIVE_ART,
    PROOF_CARDS,
    featureDescription,
    featureDocs,
    featureExtraLinks,
    featurePath,
    featureTitle,
    homeDescription,
    homeHero,
    homeTitle,
} from "./scripts/features-meta.js"

export {
    FEATURE_ART,
    FEATURE_ART_SIZE,
    FEATURE_LIVE_ART,
    FEATURE_MENU_HINT,
    FEATURE_TINT,
    LIVE_ART,
    PROOF_CARDS,
    featureDescription,
    featureDocs,
    featureExtraLinks,
    featurePath,
    featureTitle,
    homeDescription,
    homeHero,
    homeTitle,
}

const FEATURE_ESSAYS = {
    mod: {
        overview: [
            "NeonFlux turns every warning, timeout, kick, ban, purge, slowmode change and jail action into a numbered case that staff can inspect, annotate and audit at any time. Members receive a direct message naming the server, action, case number and reason, and communities can turn on private DM appeals so disputed decisions stay organized outside public channels",
            "Moderators work through chat commands or the dashboard under Moderation and safety, with every change recorded in the same history. Staff access splits into separate role areas for moderation, cases, automod, security and appeals, while DEFCON levels let administrators tighten server command access during an incident without editing channel permissions",
        ],
        pillars: [
            [
                "Dashboard and chat controls",
                "Configure staff areas, warning limits, case retention and appeals from the dashboard or chat commands. Case lookups answer in staff-only channels and route to a private DM anywhere else so member records never leak into public chat",
            ],
            [
                "Hierarchy and audit guarantees",
                "NeonFlux checks role position and permissions before every sanction, refusing actions against itself, the server owner, Administrators and higher-ranked members. Reason edits and voided warnings remain visible in case history so staff accountability stays intact",
            ],
            [
                "Escalation in practice",
                "Set a warning limit such as three warnings in thirty days to trigger an automatic timed timeout with its own linked case. Voided warnings drop out of the count, and both manual and automod warnings follow the same escalation track",
            ],
        ],
        f: [
            "Every action gets a case number, and !mod show brings it back",
            "Members get a DM when they're warned, timed out, kicked or banned",
            "Members can appeal",
            "A role you choose can read private cases on the website",
            "Keep cases as long as you choose, or until you erase them",
            "Jail a member, and give the same roles back when you release them",
        ],
    },
    auto: {
        overview: [
            "Automod screens messages in real time against named rules covering message spam, repeated text, mass mentions, link floods, multi-channel spraying, dangerous attachment extensions, coordinated raid waves, deceptive links, invites, domains and literal word lists. Matching strips invisible zero-width and direction-override characters, checks forwarded snapshots and inspects attachment hashes without ever visiting external URLs",
            "Every server begins with automod turned off and set to dry-run mode. Staff watch flagged messages appear as log-only moderation cases, tune thresholds, priorities and exemptions in chat or the dashboard Automod policy form, and switch to enforcement only once false catches are gone",
        ],
        pillars: [
            [
                "Bulk lists and dry-run tuning",
                "Paste long domain or phrase lists directly into the dashboard form, with up to one hundred rules and two thousand patterns per server. Test changes in dry run so every match logs cleanly without deleting messages or warning members",
            ],
            [
                "Strict scope and exemptions",
                "Exempt trusted roles and dedicated channels per rule, and leave webhook or bot messages untouched unless staff explicitly opt in. Each message receives at most one automated sanction across automod and security rules, never double-penalizing an author",
            ],
            [
                "Raid response in practice",
                "Pair raid-wave and channel-burst rules with deceptive-link checks to halt phishing floods within seconds. When automod enforces warnings, each match creates a standard moderation case and counts toward the server warning limit",
            ],
        ],
        f: [
            "Rules for spam, mass mentions, scam links and banned words",
            "Paste in long lists of words and patterns",
            "Try rules in dry run first, where they only log",
            "Stricter safety levels for when a raid hits",
        ],
    },
    guard: {
        overview: [
            "Protection brings together three containment tools for serious incidents in a Fluxer community: Anti-nuke burst detection, server-wide lockdown and reversible member jail. Each layer is explicit about what the bot can stop and where Fluxer's role hierarchy limits automated action, so staff never rely on silent assumptions during an attack",
            "Anti-nuke watches the activity log for bursts of channel deletions, role removals, bans, kicks, webhooks or dangerous permission grants and starts in dry-run alert mode. Server-wide lockdown pauses posting across public channels at once and restores only the permissions it changed, while jail isolates a member to one channel and holds their previous roles for release",
        ],
        pillars: [
            [
                "Reversible containment controls",
                "Manage anti-nuke limits, trusted accounts, lockdown exemptions and jail setup from chat or the dashboard under Moderation. Every stripped role, locked channel overwrite and jailed role list is stored so recovery restores exact prior state",
            ],
            [
                "Clear permission boundaries",
                "Anti-nuke never acts on the server owner, higher-ranked accounts or trusted bots, raising staff alerts instead. Uncertain Fluxer writes are never retried blindly, and recovery commands verify real server state before continuing",
            ],
            [
                "Compromised staff in practice",
                "When a hijacked moderator account starts deleting channels in seconds, anti-nuke strips dangerous roles, alerts staff and can trigger a server-wide lockdown if multiple accounts act together. Once cleared, staff restore roles and lift the lockdown cleanly",
            ],
        ],
        f: [
            "Anti-nuke spots one account deleting channels or banning people in a burst, and can take its roles",
            "It starts in dry run, where it only records and alerts",
            "It can only alert about the owner and anyone ranked at or above the bot, and a slow burn is reported, not stopped",
            "Lockdown stops posting across the server at once, then gives each channel back what it had",
            "Jail takes a member's roles and leaves one channel, and release gives the same roles back",
        ],
    },
    roles: {
        overview: [
            "NeonFlux covers five role workflows in one consistent system: Web role picker menus on the dashboard, chat reaction panels, join autoroles, reserved roles for specific user IDs and expiring temporary roles. Each workflow starts turned off so administrators enable only the options a community actually uses",
            "Reaction panels map up to twenty emojis in toggle or exclusive mode and support required or excluded prerequisite roles, plus retirement that takes back panel roles cleanly. The web picker organizes up to one hundred single-choice or multi-choice menus with allow and block lists where blocks always win, while temporary roles expire automatically on schedule",
        ],
        pillars: [
            [
                "Web menus and chat panels",
                "Publish reaction panels from reusable message drafts or build structured menus on the dashboard where members click Claim or Drop. Exclusive menus swap old selections automatically, and members can also pick choices by command without searching for the panel",
            ],
            [
                "Tracked ownership and safety",
                "NeonFlux grants only ordinary roles positioned below its own role, refusing privileged and staff roles completely. It removes a role only when NeonFlux added it during the current membership and no other feature relies on it, pausing unconfirmed changes for reconciliation",
            ],
            [
                "Onboarding and events in practice",
                "Reserve founder or contributor roles by user ID before someone joins, hold autoroles until rules verification finishes, and issue seven-day event winner roles with optional default and maximum durations that clear automatically without manual cleanup",
            ],
        ],
        f: [
            "Separate menus, each pick-one or pick-many",
            "Choose which roles and members can use it",
            "Staff roles can't be picked",
        ],
    },
    ver: {
        overview: [
            "Verification gates server access behind a published rules agreement before new members receive an access role. Communities can run lightweight reaction acceptance or enable the optional advanced browser check called Guide the spark, where a member opens a private ten-minute link, signs in with their Fluxer account and completes a short interactive check",
            "When rules verification is configured, other member features such as autorole, temporary roles, event RSVPs and birthday opt-in wait until the member accepts the rules. Staff manage the rules draft, role mapping and advanced challenge toggle from either chat commands or the Verification section in the dashboard",
        ],
        pillars: [
            [
                "Rules panels and browser checks",
                "Pair a custom rules draft with a reaction emoji for one-step acknowledgement, or turn on the advanced visual challenge with Turnstile protection and a ninety-second completion window tied to the member's own Fluxer account",
            ],
            [
                "Accessible fallback and safety",
                "Every challenge screen includes a staff assistance reference so anyone unable to complete motion tasks can be approved manually through review commands. NeonFlux grants only ordinary roles below its own position and reconciles unconfirmed writes safely",
            ],
            [
                "Newcomer gating in practice",
                "Keep public channels read-only for new arrivals until they pass verification in the rules channel. Once approved, NeonFlux grants the Member role, releases queued autoroles and records the acceptance status for staff checks",
            ],
        ],
        f: [
            "A browser check and a moving puzzle",
            "Staff can step in for anyone who can't use motion",
            "Or have people react to the rules",
        ],
    },
    wel: {
        overview: [
            "Welcome handles public channel greetings, private DM arrivals, departure notices and a guided newcomer checklist built directly from features the server already runs. Each route points to a named publishing template with member, server and channel placeholders, so staff update copy once without reconfiguring routes or channels, and member join lookups stay available in staff channels",
            "Administrators choose whether channel and DM welcomes fire immediately on join or wait until the member passes rules verification. A five-step newcomer checklist attaches to either greeting, tracking each member once per membership, automatically omitting steps whose panel, menu or rules gate is turned off and awarding an optional completion role once every step finishes",
        ],
        pillars: [
            [
                "Reusable templates and previews",
                "Edit arrival, private DM and departure templates in the dashboard Greetings section or from chat, preview rendered messages safely in a staff channel, inspect recent greeting history and tune per-minute rate limits and retention days",
            ],
            [
                "Reliable delivery guarantees",
                "Greetings apply only to human joins seen within fifteen minutes, queue cleanly while DEFCON is below 3, skip quarantined accounts and fall back to the saved configuration snapshot if a later template edit makes rendering invalid",
            ],
            [
                "Guided first steps in practice",
                "Wait until a newcomer passes rules verification, send a tailored welcome carrying a three-step checklist pointing to reaction panels, role menus and introductions, and grant a permanent Settled role once every step is checked off",
            ],
        ],
        f: ["A short checklist for newcomers", "Newcomer roles given automatically"],
    },
    tic: {
        overview: [
            "Tickets give members a structured private channel to reach staff without posting personal details in public chat. Opening a ticket starts a guided DM intake where plain replies answer each question, members review answers and see who will read the conversation before submitting, and NeonFlux creates a dedicated channel for the requester and support roles",
            "Servers can define multiple categories such as general help or moderation reports, each with its own parent channel group, private or public visibility, support roles, opening questions and reusable canned replies. Closing a ticket removes requester send access, captures a transcript of the channel and public threads, and allows reopening before retention expires",
        ],
        pillars: [
            [
                "Structured intake and staff tools",
                "Configure up to twenty-five intake questions and optional reaction panels per category from chat or the dashboard Tickets page. Staff claim tickets, set priority levels, post canned replies, inspect intake answers and record private staff-only notes",
            ],
            [
                "Privacy and retention controls",
                "Support roles stay separate from moderation roles, and staff notes or intake answers never display in the requester-visible channel. Administrators choose retention from one to three hundred sixty-five days, erase stored transcripts and reconcile interrupted channel operations",
            ],
            [
                "Support triage in practice",
                "A member reacts on a support panel, answers two intake questions in DM with options to step back or cancel, and lands in a private channel claimed by support staff. Once resolved, staff close the ticket and export the transcript",
            ],
        ],
        f: [
            "Your own questions when a ticket opens",
            "You choose which roles handle support",
            "Saved replies staff can send",
            "You choose how long tickets are kept",
        ],
    },
    help: {
        overview: [
            "Help desk turns Fluxer forum and media channels into organized community support spaces alongside numbered member suggestions. Each new help post receives a custom greeting, unanswered posts receive a single gentle nudge after a configured wait, and either the post author or staff can mark the thread solved and close it in one command",
            "Staff maintain up to fifty reusable saved answers for recurring questions and can escalate tricky forum posts straight into a private support ticket with the thread linked. A built-in thread guard monitors Fluxer's one-thousand active thread ceiling and alerts staff before busy forums hit the cap",
        ],
        pillars: [
            [
                "Forum answers and suggestions",
                "Manage up to ten help forums, saved answers and suggestion channels from the dashboard or chat. Suggestions track upvotes, downvotes and staff states from under review through planned, completed or declined with automatic author DM updates",
            ],
            [
                "Thread budget and safe tags",
                "NeonFlux creates missing solved and suggestion status tags automatically when permitted, applies channel auto-archive defaults on an hourly pass and suppresses notifications from mentions inside saved answers",
            ],
            [
                "High-volume support in practice",
                "When a newcomer asks a common setup question in the help forum, staff post a saved answer in seconds, the author closes the post with a solved tag and private account issues escalate straight into a support ticket",
            ],
        ],
        f: [
            "Saved answers, posted with !answer",
            "The author or staff close a post with !solved, and the solved tag is created automatically",
            "Suggestions in text, forum and media channels, including regular forum posts",
        ],
    },
    lev: {
        overview: [
            "Leveling rewards ongoing conversation across a Fluxer server with configurable XP per message, anti-spam cooldowns, member rank cards and paginated leaderboards with shared ranks on ties. Messages from bots, webhooks, direct messages, commands, edits and identical repeats within ten minutes earn nothing, keeping progression tied to genuine community participation",
            "Administrators map roles to any level up to one thousand and choose whether reward roles stack as members climb or replace earlier tiers with the highest earned rank. Switching between stack and replace modes reconciles existing members automatically, removing only roles NeonFlux granted itself while leaving manual and other feature roles untouched",
        ],
        pillars: [
            [
                "Flexible XP and reward rules",
                "Adjust XP per message, cooldown windows, allowed channels, excluded roles and non-pinging level-up announcements from the dashboard Leveling page or chat. Limit notices to reward levels and paste bulk lists of up to five hundred channels and two hundred fifty reward roles",
            ],
            [
                "Privacy and audit safety",
                "Leveling stores only scores and counts, never message text, names or pictures. Manual XP corrections, single-member resets and seasonal server resets require preview confirmation and write an audit trail kept for one hundred eighty days",
            ],
            [
                "Community milestones in practice",
                "Limit XP to active discussion channels, skip off-topic spam channels and grant a Regular role at level five. Members check progress anytime with rank and leaderboard commands, and returning members keep their earned XP and restore roles on their next message",
            ],
        ],
        f: ["A leaderboard and !rank", "Stack earlier reward roles or replace them with the highest earned rank"],
    },
    eve: {
        overview: [
            "Events let staff publish timezone-aware gathering cards in text, announcement, forum or media channels with optional daily or weekly repeats, seat limits, automatic waitlists and configurable reminders. Members respond Going, Maybe or Not going by reacting directly on the card or through chat commands, and every date displays in each member's own time zone",
            "When staff reschedule a published event, NeonFlux edits the card and notifies Going and Maybe attendees by DM. Optional discussion threads open per event and close automatically when it finishes, while opt-in birthday and join-anniversary routes celebrate community milestones on local schedules without ever storing birth years or ages",
        ],
        pillars: [
            [
                "Cards, repeats and waitlists",
                "Draft up to fifty active events in the dashboard or chat with exact civil time zones, daylight-saving rules, repeat horizons and seat caps. When a Going member removes their reaction, the next verified waitlisted member moves up automatically",
            ],
            [
                "Consent and permission checks",
                "Reaction RSVPs work even inside read-only announcement channels as long as members can view history. Birthday and anniversary posts require explicit DM opt-in from each member, clear automatically on server exit and reset consent if staff change the destination channel",
            ],
            [
                "Weekly meetups in practice",
                "Schedule a recurring study session or game night in a forum channel with twenty seats and reminders twenty-four hours and one hour before start. Attendees react once to reserve a spot, join the discussion post and get a DM notice if times change",
            ],
        ],
        f: ["Members RSVP by reacting on the event card or in chat", "Birthdays and anniversaries too"],
    },
    pro: {
        overview: [
            "Profiles and showcases give members a personal introduction card and a structured way to share creations inside a Fluxer community. Members edit a short bio, up to three links and an accent color on the web dashboard, and anyone in the server can look up a profile in chat along with earned level rank and optional birthday month and day",
            "Showcases turn web submissions into clean bot-posted embeds in a text or announcement channel, or dedicated titled posts inside a forum or media channel. Authors edit or delete their own showcases from the website and NeonFlux keeps the posted channel message or forum title synchronized automatically",
        ],
        pillars: [
            [
                "Web editing and channel sync",
                "Enable profiles and showcases separately under Community in the dashboard, pick the target channel, set per-member showcase caps and intervals, and let members update bios or project cards without formatting markdown by hand",
            ],
            [
                "Automod screening and access lists",
                "Every profile bio and showcase submission passes through the server's automod word, domain, invite and deceptive-link checks before saving, even in dry run. Role and user allow or block lists control access cleanly, and NeonFlux never hosts uploaded files",
            ],
            [
                "Creator communities in practice",
                "Point showcases at an art or builds forum with a three-post limit and two-hour cooldown. Members submit images via HTTPS links on the dashboard, keep their project threads updated and share their portfolio links on their profile card",
            ],
        ],
        f: ["Members write their own on the website", "Showcases post to text, announcement, forum or media channels"],
    },
    msg: {
        overview: [
            "Messages combines structured server publishing with automated community feeds and channel upkeep. Administrators author plain or embed announcements as reusable drafts and templates, edit published bot posts safely from updated drafts and schedule up to fifty active one-off or repeating announcements in exact local time zones",
            "Alongside publishing, servers can post push-based YouTube upload and Twitch live alerts without polling, follow Bluesky accounts without API keys, pin refreshing sticky messages at the bottom of busy channels, add custom commands or autoresponders, keep a sidebar dashboard link and clear expired messages on per-channel cleanup policies",
        ],
        pillars: [
            [
                "Drafts, schedules and live feeds",
                "Compose embeds with up to twenty-five fields in the dashboard or chat, preview before posting and manage scheduled posts, ten YouTube channels, ten Twitch streamers and Bluesky feeds from the Messaging workspace, including forum channels where each alert opens its own post",
            ],
            [
                "Safe delivery and cleanup guards",
                "Published posts and alerts neutralize stray mentions so titles never ping everyone, and uncertain sends pause for reconciliation instead of duplicating. Cleanup previews deletions first, skips pinned or protected panel messages and stores only IDs and outcomes, never message text",
            ],
            [
                "Community newsroom in practice",
                "Queue weekly release notes on a repeating schedule, route streamer live cards straight into an alerts forum, keep a sticky guideline notice at the bottom of a questions channel and auto-clean passing chat older than seven days",
            ],
        ],
        f: [
            "Alerts when a streamer goes live, a video goes up or a Bluesky account posts",
            "Sticky messages, custom replies and cleanup",
        ],
    },
    voi: {
        overview: [
            "Voice gives members on-demand temporary rooms the moment they join a generator channel, moving them into a fresh channel named from a template and removing empty rooms automatically after forty-five seconds. Room owners rename, lock, hide, set member limits, pick voice regions and allow or block specific members from chat, an in-room reaction card or the web dashboard",
            "Paired with Looking for group, members can also post activity cards with a target party size and expiration timer. Once every seat fills through reactions or commands, NeonFlux creates a private voice room limited to the group and hands ownership straight to the host",
        ],
        pillars: [
            [
                "Three ways to control rooms",
                "Configure up to ten generators from new or existing voice channels in the dashboard or chat. Room owners adjust locks, visibility and seat caps using prefix commands, quick reactions on the room card or the Your voice room web page",
            ],
            [
                "Clean ownership and boundaries",
                "NeonFlux deletes only rooms it created, never generator channels, and honors server hierarchy by posting a room link when Fluxer blocks moving higher-ranked members. Leaving owners allow remaining members to claim room control cleanly",
            ],
            [
                "Gaming lobbies in practice",
                "A member opens a four-player co-op lobby in the group channel. Three teammates react to join, NeonFlux opens a private voice room for those four players alone and deletes the room automatically once the session wraps up",
            ],
        ],
        f: [
            "Join one channel and get your own room, from a new generator or an existing voice channel",
            "Name rooms with a pattern, like Mia's room",
            "Lock a room, hide it or change its limit from chat, a reaction card or a web page",
            "Post what you want to play and others join with a reaction or command",
        ],
    },
}

export const FE = FE_META.map((item) => ({ ...item, ...FEATURE_ESSAYS[item.k] }))

// The opening box on the homepage draws exactly these. Its shader and picture sheet are made for this many
export const BOX = FE.filter((feature) => !feature.notInBox)

export const homeFaqs = [
    {
        question: "Can I invite this bot to my server?",
        answer: "No hosted public invite is offered. NeonFlux is built to self-host: Run your own copy for one community or as a multi-server bot",
    },
    {
        question: "What does it cost?",
        answer: "The code is free under Apache 2.0. You only pay for wherever you choose to run it",
    },
    {
        question: "What do I need to run it?",
        answer: "Node, pnpm, a Fluxer bot account and a Convex backend, either on Convex Cloud or self-hosted",
    },
    {
        question: "Why Convex for the backend?",
        answer: "Convex keeps the dashboard updated live without page refreshes. You can use Convex Cloud or host it yourself, and its source is public under FSL-1.1-Apache-2.0, so you are never locked in",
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
