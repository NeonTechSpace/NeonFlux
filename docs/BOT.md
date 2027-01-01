# Run and develop the bot

This guide is for operators running NeonFlux and contributors working on its bot. The bot uses Fluxerly's native Effect API, stores durable state in the Convex [backend](BACKEND.md) and shares its settings with the [dashboard](WEB.md). It ignores system notices and servers it does not serve, and ignores bot and webhook messages unless `!automod bots on` has automod check them or [metadata logs](#metadata-logs) record a webhook's messages

Examples use the default `!` prefix. Each server can choose its own prefix, and the bot's help text prints that prefix. Commands sent in a one-to-one DM always use `!`

## Set up and run

### Prepare the workspace

Use the Node version in [the version file](../projects/.node-version) and an installed pnpm 12 bootstrap. The workspace selects its pinned pnpm version. From `projects/`, run:

```sh
pnpm install --frozen-lockfile
pnpm run check
```

The check verifies formatting, then typechecks, builds and tests the contracts, backend, bot and website without a Fluxer token or network connection. After a bot change, `pnpm --filter @neonflux/bot run check` runs the bot's checks alone

### Configure a server

1. Create a Fluxer application with a bot account and invite it to the server it should manage (replace `<application ID>`):

```text
https://fluxer.com/oauth2/authorize?client_id=<application ID>&scope=bot&permissions=9008694797888758
```

2. Give the bot permission to read messages and send replies in the channels it should serve
3. Copy [the environment example](../projects/bot/.env.example) to `projects/bot/.env` (or enter the same keys in Portainer or Railway)
4. Set `FLUXER_BOT_TOKEN` to the private bot token
5. Set up the [backend](BACKEND.md) for the server, then set `CONVEX_URL` and `NEONFLUX_BOT_API_SECRET`

| Variable | Value |
| --- | --- |
| `FLUXER_BOT_TOKEN` | Private bot token |
| `CONVEX_URL` | Convex deployment URL: `https://<deployment>.convex.cloud`, `https://convex.example.com`, or `http://127.0.0.1:3210` over loopback |
| `NEONFLUX_BOT_API_SECRET` | The backend's bot credential, the same text as in the Convex deployment, at least 32 characters and without surrounding spaces |
| `NEONFLUX_SERVER_ID` | Only without a backend, the one server the bot serves. With a backend it lives in the Convex deployment, and the bot refuses to start while its own environment sets it |
| `NEONFLUX_SERVER_MODE` | Only without a backend, where only `single` works. With a backend it lives in the Convex deployment, and the bot refuses to start while its own environment sets it |
| `NEONFLUX_CUSTOM_STATUS` | Optional presence text of at most 128 UTF-16 code units, shown at DEFCON 3 in single mode and always in multi mode |
| `NEONFLUX_BACKUP_KEY` | Optional backup recovery key, see [backup and restore](#selective-backup-and-restore) |
| `NEONFLUX_CACHE_SNAPSHOT_DIR` | Optional local directory for warm structural cache snapshots (guilds, channels and roles only, never members, users, messages or voice states). Snapshots older than one hour are ignored, and leaving it unset disables disk snapshots. Container images pre-create `/var/cache/neonflux` |
| `NEONFLUX_HEALTH_PORT` | Optional port for monitoring on `127.0.0.1`. `/livez` answers 200 while the bot runs and `/readyz` while it is connected to Fluxer. The container image asks `/readyz` as its health check, which passes while the port is unset |

The Convex deployment owns the server scope and the website origin. At startup the bot asks the backend for both and adopts them, so `NEONFLUX_SERVER_MODE`, `NEONFLUX_SERVER_ID` and `NEONFLUX_WEBSITE_URL` belong in the deployment, as [the backend guide](BACKEND.md#environment-variables) lists them. With a backend, the bot refuses to start while its environment sets the server mode or ID, with a message naming the variable to remove, and the bot never reads a website origin from its environment. Without a backend, the bot serves the one server `NEONFLUX_SERVER_ID` names. Commands that need no stored data still work, such as `!ping` and `!custom help`, while features that store data are unavailable

`CONVEX_URL` must use HTTPS (`https://...`) or loopback HTTP (`http://127.0.0.1:...`, `http://localhost:...` or `http://[::1]:...`), and cannot contain credentials, a path, a query or a fragment. It is the deployment URL, not the HTTP Actions URL ending in `.convex.site`. Plain Docker container hostnames such as `http://convex-backend:3210` exit with code 1: Use `network_mode: "service:convex-backend"` with `CONVEX_URL=http://127.0.0.1:3210` for local or bot-only Docker hosting, or an HTTPS reverse proxy (`https://convex.example.com`) on a public host. Set both backend variables or neither

The bot calls the backend's functions with the Convex client and never sends the secret itself. It sends a key derived from it, as [the backend guide](BACKEND.md#service-authentication-and-errors) describes

Process environment variables take precedence over the file. Missing or invalid configuration stops startup with an actionable message and exit code 1. Messages name variables, never their values. Keep the token and backend credential private and separate

### Start and stop

To run the published GHCR container image (`ghcr.io/neontechspace/neonflux-bot:latest`, non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`, pre-created `/var/cache/neonflux`, no HTTP port unless `NEONFLUX_HEALTH_PORT` opens one inside) instead of building from source, follow [the self-hosting guide](SELF_HOSTING.md) for Docker Compose, Portainer Stacks or Railway.

From a source checkout in `projects/`, run:

```sh
pnpm run build
pnpm run start
```

`pnpm run start` runs the last build in `bot/dist`, so build again after a change. It and the container image start Node with `--optimize-for-size`, which [about halves the memory in use](TECHNOLOGY.md#bot), so a start command of its own should keep it. During development, `pnpm run dev:bot` runs the bot from its source and restarts it when a file changes, without a build.
Send `!ping` in the server and expect `Pong!`. Press Ctrl+C to stop. SIGINT and SIGTERM give running handlers the SDK's five-second drain window. Set the SDK's `FLUXERLY_DEBUG` variable for more diagnostics

Before connecting, the bot adopts the backend's scope and website origin. Scope variables in the bot environment stop startup before any backend request. A refused key, a backend that is not configured, an unreachable backend and an unknown answer each stop startup with their own message. A backend that does not answer gets six tries over about a minute first, so one that starts together with the bot is no problem. A backend that is not configured logs the variable to fix in the Convex deployment's logs. Update the backend before the bot

Once its servers are starting, the bot logs one Info line, such as `NeonFlux started in single mode for server <id>, website origin set, backup key not set`. In multi mode it names how many servers Fluxer lists instead. The line says only whether the website origin and the backup key are set, never their values. With a backend, the first answer of the [bill guard](#optional-work-limits-and-the-bill-guard) adds `Backend budget: normal`, `warning`, `paused` or `not set`

In single mode the bot also reads the list of servers Fluxer shows it, without delaying startup. When the full list lacks the configured server, it warns `NeonFlux is not in server <id>. Invite the bot to that server or set NEONFLUX_SERVER_ID to the right server`, because the bot would otherwise connect and answer nothing. With a backend, the warning says `set NEONFLUX_SERVER_ID in the Convex deployment to the right server` instead. Invite the bot to that server, or correct `NEONFLUX_SERVER_ID` where the warning says, and restart. A list cut off at 100,000 servers or a failed read logs nothing

Every ten minutes with activity or queued events, the bot logs one Info line with that interval's Fluxer requests, backend requests, handled events, rate-limit waits, dropped events and skipped optional jobs, plus live queued event counts and bytes and the three busiest Fluxer routes and backend paths. An idle interval with empty queues logs nothing

### Simulate offline

Run the bot interactively against Fluxerly's seeded offline test world without credentials, a Convex deployment or a network connection, from `projects/`:

```sh
pnpm --filter @neonflux/bot run simulate
```

[simulate-bot.ts](../projects/bot/scripts/simulate-bot.ts) binds the simulator's default server (`Fixture Guild`) with lightweight in-memory stores for general settings (starting in plain-text reply style), AFK and setup checks so `!ping`, `!help`, `!setup`, `!health`, `!recovery`, `!prefix`, `!replies`, `!nickname` and `!afk` work out of the box. Switch personas with `:persona member`, reset state with `:reset` or export a recorded session as a runnable `node:test` file with `:export <file>`

For a scripted check, put one command per line in `bot/session.txt` and run the following from `projects/`. The simulator enforces the base permissions checked by `!health`. Strict mode fails on undeclared writes or unexpected bot errors. The JSON report separates attempted sends from delivered replies, and the exported test replays the commands since the last reset

```sh
pnpm --filter @neonflux/bot run simulate --script session.txt --strict --json --export session.test.ts
node --test bot/session.test.ts
```

A warning about failed background work names its cause in log annotations. `cause.error` is the failure's error class, or `unknown` for a class NeonFlux does not list, and `cause.defect` says whether it was a bug rather than an expected failure. `cause.code`, `cause.stage`, `cause.operation`, `cause.route`, `cause.reason` and `cause.outcome` follow only when the value is one of the fixed names NeonFlux, its backend, the Fluxer SDK or Effect define for that field, and `cause.status` only as an HTTP status. Any other value, such as the sentence of a backend refusal or a raw path, is left out, so the annotations never hold message text, names, request or response bodies or secrets. A Fluxer SDK error carries no `cause.operation`

### Shared behavior

- Replies suppress user, role, everyone and reply-author notifications. The one exception is the `!escalate` reply, which notifies the post's author
- Management replies appear in the channel where the command was sent. Use a staff channel for configuration
- Commands never ask for revision numbers. A chat change applies to the current state, which the bot reads right before it writes, so when two staff members change the same thing, the later change wins. The dashboard keeps its own conflict check, as [the dashboard guide](WEB.md#saving-and-live-updates) describes
- Events and scheduled posts are named by their name, such as `!event show study`. Records that have no name, such as cases, tickets, suggestions and posts, keep their numbers
- Text at the end of a command needs no quotes, such as a reason in `!warn @user Spamming links` or the idea in `!suggest Add a movie night`, and a suggestion, greeting, rules text or ticket reply keeps its line breaks. An apostrophe inside a word, as in don't, counts as text and needs no escape
- A member, role or channel is given by its ID or by a mention of its own kind. A role mention where a member is expected is refused, and the same holds for each other pairing. Plain whole numbers such as case numbers and counts are written without leading zeros. The number inside a duration may keep them, as in `07d`
- A list with more pages ends with a `Next` line. Send the same command with `next` at the end, such as `!cases next`, for the following page. The bot remembers each member's place in each list in memory, so after a restart a list starts again from its first page
- Commands and actions, such as moderation, role changes, channel permission changes and purges, read current server, role, member and channel data from Fluxer right before they act. A failed read denies the request
- Evaluating everyday activity, such as message protection, automod, custom responses, leveling, metadata logs, role panel reactions and vote reactions on suggestion cards, uses copies of server, role, member and channel data that the bot keeps in memory, and reads Fluxer only for what it lacks. Gateway events keep the copies current
- A message in a thread or forum post counts as in its parent channel for channel rules: automod channels and exemptions, honeypot channels, custom response channels, leveling's channels that earn XP and excluded channels and metadata logs' message and excluded channels. A rule that lists the thread itself also matches. The bot learns a thread's parent from thread events and the channels it keeps, or otherwise from one channel read
- The bot never automatically repeats a native action whose outcome is unknown. Such work stays visible as uncertain, and status or reconcile commands read the exact known message or member without resending
- Durable worker state, such as greeting, schedule and cleanup queues, lives in the backend. Workers resume it after a restart
- Each gateway session uses streaming zstd compression and asks Fluxer not to send event types the bot does not handle, such as typing notices and presence updates, so they cost no bandwidth or decoding
- A message update that only adds or changes link previews or other embeds is ignored. The bot remembers the edit time, pin status and flags of the last 10,000 messages it saw, and an update that changes any of them, or concerns an older message, still reaches automod, security and metadata logs
- Background workers for dashboard changes, web verification, events and their discussion threads, scheduled posts, birthdays and anniversaries, suggestion cards, message cleanup, metadata logs, level rewards, temporary roles and expired groups run only when the backend reports due work for their server, so a server without due work causes no backend requests. One dispatcher for the whole bot asks the backend at startup, at once when the backend signals new work, when work the bot's own requests created becomes due and at the next due time the backend names. Without any of these it still asks every ten minutes while push is connected, or every 30 seconds while push is unavailable. It asks at most once every three seconds, so new work usually starts within a few seconds. Work for a server that is still starting reaches it once it has started. If the backend cannot answer, the dispatcher waits 10 seconds and then twice as long after each failure, up to five minutes. When new work is signalled during such a wait, it tries once early, three seconds after its last try, at most once per wait

### Optional work limits and the bill guard

Some per-message work is optional, so the bill guard can pause it. The check of ordinary text for autoresponders, logged webhook posts and logged webhook edits and deletions have limits of their own, so one very busy server cannot take a large share of the backend calls every server shares. Each server has its own token bucket for each: It may spend a burst at once, then the refill rate. A message over the limit skips that check only, and the ten-minute cost line counts it as a skipped optional job

| Work | Backend calls per message | Limit |
| --- | --- | --- |
| AFK: clearing the author's status and naming AFK members a message mentions | One, none when the author and every member mentioned are known to have no status | None |
| Custom commands | One, or two when a definition needs the member's roles | None |
| Autoresponder check of text that is not a command | None while the text fires no enabled autoresponder's trigger, else one, or two when a definition needs the member's roles | 30 at once, then 60 a minute |
| Message XP credits | One, or two for a member's first credit since a start or a leveling change, none while the member is inside the cooldown | None |
| Voice XP | One per server every 5 minutes while at least two people talk in a call | None |
| Analytics counting | None, counts leave in batches | None |
| Sticky message reposts | One per repost, at most once per interval in each of up to five channels | None |
| Help desk reply reminder records | One per new post in a help desk forum while reminders are on | None |
| Logged webhook posts | One per post while `!logs metadata webhook-posts` is on, none while it is off | 30 at once, then 30 a minute |
| Logged webhook edits and deletions | One per edit or deletion while message events are logged, shared by both, and an edit or deletion over the limit is not logged | 30 at once, then one a minute |

AFK remembers, for each server, up to 5,000 members it knows to have no status. A member leaves that memory when they set a status, and joins it only after a backend answer, so a failed call hides nothing. XP keeps one waiting message for each member, and the bot remembers up to 5,000 members' next earning time from the backend's last answer, so messages inside the cooldown cost no call. `!level` and `!preset` commands and a leveling or preset change on the website forget those times, and `!mydata delete` forgets the member's own. The bot remembers the same members' score state the same way, so a later credit skips the check before it, and the backend refuses a credit whose state changed, which the bot then checks again. A full XP queue of 1,000 members skips a message and counts it as a skipped optional job

The bot learns the triggers of a server's enabled autoresponders from the first message that fires none and keeps them until an `!auto` or `!preset` command, a dashboard change or a restore. Text that fires one still goes to the backend, which decides about channels, roles and cooldowns

At DEFCON 3 an ordinary message of the server owner, an Administrator or a member with a NeonFlux staff role costs no automod call, because automod and security never act on them

Moderation, automod, security, join protection, DEFCON, built-in commands, including `!afk`, and background workers are never limited or paused

The [bill guard](BACKEND.md#bill-guard) adds a monthly budget of backend calls, set in the Convex deployment. The bot reports its calls every five minutes, and the answer tells it the guard's state. At the warning share the bot logs one warning a month. At 90 percent of the budget the bot pauses every kind of optional work in every server until the month rolls over in UTC or the budget is raised, and logs when it pauses and resumes. An invalid budget setting in the deployment pauses optional work the same way, with a warning that the deployment's logs name the variable to fix, until a report succeeds again. Moderation, built-in commands and the rest of the bot keep running

## Help, setup and health

| Command                              | Behavior                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!help`                              | List the groups that hold a command the member can use, each with one line on what it covers: Basics, setup, moderation, roles, messages, support, community and voice                                                                                                          |
| `!help <group>`                      | List the group's commands the member can use, one line each, such as `!help support`. A feature or command name, such as `!help tickets` or `!help mod`, opens the group that holds it, and an unknown name gets the closest match                                              |
| `@NeonFlux help`                     | The same as `!help`, for members who do not know the prefix. Add a group after `help` to open it                                                                                                                                                                                |
| `!<command> help`                    | Show a command's most used forms, at most eight, such as `!custom help`. Help for a command with more forms ends with a line pointing to `help all`                                                                                                                             |
| `!<command> help all [next]`         | List the forms that help leaves out, 10 at a time, such as `!custom help all`                                                                                                                                                                                                   |
| `!setup`                             | Show how many features are on, counting those that need a step, then name the features that are on, those that are on but need a step, and those that are off                                                                                                                   |
| `!setup <feature>`                   | Show one feature's state, its next step, the permissions or roles it lacks and its dashboard page, such as `!setup tickets`. The feature may be its name or a word of it, with or without spaces and in singular or plural, or one of its commands, such as `ticket`, `automod` or `goodbye`                                                                                  |
| `!health`                            | Sum up whether NeonFlux reaches its data service and Fluxer, how many permissions it lacks for the features that are on and which features need them, how many roles it gives rank at or above its own role, and how many safety warnings the audit of the server's roles found |
| `!health permissions\|safety [next]` | List each missing permission with the features that need it and each role that ranks too high, or each safety warning with its fix, 10 at a time                                                                                                                                |
| `!recovery`                          | Count what needs attention in each area, such as `Tickets 1, Publishing 2`: work that failed, got stuck or was not confirmed, features that are on but need a step and the permission problems of the latest check                                                              |
| `!recovery <area> [next]`            | List one area's entries with when each happened, 10 at a time, such as `!recovery tickets`. Entries that share a fix name it once                                                                                                                                               |
| `!recovery <area> <number>`          | Show one entry of that list with the step that resolves it, such as `!recovery tickets 1`                                                                                                                                                                                       |

Help lists a command when the member's server permissions open it. Everyone sees member commands. Members with Kick members, Ban members, Time out members, Manage messages, Manage channels, Manage roles or Manage threads also see the staff commands, whose staff roles are still checked when they run. Manage community opens `!setup`, `!health`, `!recovery`, `!preset` and `!stats`, and the server owner and Administrators see every command. Help prints the server's prefix, except on lines about commands sent in a DM, which always use `!`. `!setup`, `!health` and `!recovery` are for the server owner and members with Manage community or Administrator

A prefixed word that is not a command and is close to one the member can use gets one reply naming up to five of them, closest first, such as `Did you mean !help?` or `Did you mean !roles or !rules?`. That covers built-in commands open to the member and the server's custom commands the member can use in that channel, except role-limited ones. Close means one missing, extra or changed letter, with two swapped neighboring letters counting as one, and two such mistakes when both the word and the name have seven or more letters and start with the same letter. A changed letter counts only when it is a key next to the right one on a QWERTY or QWERTZ keyboard or sounds alike, so `!oing` and `!halp` get a hint and `!pink` does not. A form of a built-in command gets a hint with at most one word after it, such as `!tickets` or `!appeals list`, not `!tickets are sold out`. A missing or extra letter counts as closer than a changed one. Only the first word is checked, so a mistake in a later word gets that command's own usage reply. Real words close to a command can still get a hint, such as `!stars` for `!stats`. Other text after the prefix gets no reply, and a custom command of that name is never treated as unknown. In a one-to-one DM, a command that works only in a server, such as `!help`, gets one line saying to send it in the server, and a name that is no command gets one line pointing to `!help`

`!health permissions` names each missing permission once with the features that need it, such as `Kick members: Moderation`, and each role NeonFlux gives that ranks at or above its own role, then says to grant the permissions to the NeonFlux role and move it above those roles. It checks the bot's server-wide permissions, so a channel override that denies NeonFlux in one channel is not reported. While the backend cannot be reached, no command passes its DEFCON gate, and `!health` alone still answers and says so. Roles it checks are all those autorole, reservations, reaction and verification panels, the role picker, temporary roles, the newcomer checklist and level rewards assign. A listed role that was deleted is named with the features that still give it, except temporary roles, which end by themselves, and `!setup <feature>` and `!recovery` name it too. The dashboard's overview shows the same check, see [the dashboard guide](WEB.md#dashboard)

`!health safety` reports each finding of the safety audit with its fix:

- A role that gives a dangerous permission to every member through the everyone role, or to 20 or more members. Dangerous permissions are Administrator, Manage community, Manage roles, Manage channels, Manage webhooks, Ban members, Kick members, Time out members, Manage messages and Use @everyone/@here and @roles. Member counts come from Fluxer's member search, one request per role for up to 10 roles, Administrator roles first and then from the lowest role up. The searches share Fluxer's 40 member requests per server every 10 seconds with the member reads every other feature makes, and a website check answers within two minutes, so a check counts no more. The search needs a member management permission such as Manage roles, and a role whose count cannot be read is left out
- While moderation is on, a staff role that lacks the permissions its staff area's commands check on the member who runs them. Moderation staff need Kick members, Ban members, Time out members, Manage messages and Manage channels, and security staff need Time out members, Manage roles and Manage channels. Case, automod and appeal staff need none. Permissions come from the role and the everyone role, and a [bot-only right](#bot-only-staff-rights) the role holds counts as the permission its commands check An enabled bot-only moderation grant is treated as an intentional subset. Other permissions stay unavailable unless granted separately
- While [bot-only rights](#bot-only-staff-rights) are on with a grant, any limit above its default rate
- While anti-nuke is on, a role with a dangerous permission that ranks at or above NeonFlux, since [anti-nuke](#anti-nuke) can only alert about its members The bot’s own top role is omitted only when a completed member search confirms that nobody else holds it
- Autorole, reaction roles or the role picker being on without rules verification while the server has a Fluxer verification level. Fluxer skips its verification level for every member who has any role, so a role from these features lets a member past it. The fix is to turn them off when the verification level must hold, or to set up rules verification, which gives its role only after a passed web check and makes the others wait for it
- A metadata log destination receiving the `security` category or security and invite events that `@everyone` or a non-staff role can view (`security-log-public`), since security logs can carry invite codes and staff alerts. Restrict that channel to staff roles only
- A [member report](#member-reports) channel that everyone can read, under the same finding with `feature: "reports"`. The bot posts no reports there until it is private

When a moderation action, a role panel, autorole, verification, role picker or temporary role change, a ticket creation, a temporary voice room change or a group card or room fails because of NeonFlux's permissions or role position, the reply names the fix the same way. A moderation action against a member whose highest role is not below the moderator's says so too

### Recovery inbox

`!recovery` counts what needs attention in each area, in the order of its entries, current state first and then newest first. `!recovery <area>` lists that area's entries 10 at a time with what happened and how long ago, and `next` shows the following page. The area is its name or a feature's word, such as `tickets`, `welcome` or `permissions`, and features that are on but need a step are under `setup`. `!recovery <area> <number>` shows the command or step that resolves one entry, such as `!publish reconcile 7`, `!temprole reconcile @member` or `!roles next colors`, and a list whose entries share one fix names it once. Commands name members by mention and role panels by name. The dashboard's [recovery inbox](WEB.md#problems) shows the same entries. It collects what features already record and adds no tracking of its own:

| Source | Shown |
| --- | --- |
| Posts | Posts with an unknown outcome until they are reconciled or resolved, including scheduled, event, birthday, anniversary, suggestion card and YouTube alert posts, and failed posts of the last seven days |
| Role changes | Role changes with an unknown outcome that wait for a check from role panels, rules verification, autorole, temporary roles, level rewards, the role picker and the newcomer checklist |
| Role removals | Role withdrawals of a panel or autorole that stopped at a role change that needs a check, each with the command that continues it |
| Temporary roles | Grants with a problem, such as missing Manage roles or a role change NeonFlux could not confirm, except grants that wait for their member |
| Sticky messages | Stickies that stopped because NeonFlux cannot post in their channel |
| Tickets | Tickets whose create, close or reopen has an unknown outcome |
| Message cleanup | Deletions of the last seven days that failed or have an unknown outcome, enabled channels that are blocked and channels whose cleanup NeonFlux turned off because they are gone or hidden from it |
| Greetings | Welcome, DM and goodbye greetings with an unknown outcome, and failed ones of the last seven days |
| Scheduled and birthday or anniversary posts | Deliveries waiting because NeonFlux cannot post in their channel, and scheduled posts of the last week that were never sent for that reason |
| Metadata logs | The number of failed deliveries and deliveries with an unknown outcome, security alerts included, and log channels whose posts wait because NeonFlux cannot post there |
| Help desk | A thread budget warning of the last seven days |
| YouTube alerts | Followed channels whose alerts NeonFlux turned off because their channel is gone or it cannot post there, with the fix, and channels whose subscription with YouTube keeps failing |
| DEFCON | A level below 3, which pauses automation |
| Features | Features that are on but need setup, such as a channel or a first entry. An enabled custom command or autoresponder module needs an enabled definition |
| Permission check | The problems of the latest permission check, with the time it ran. `!health` and the dashboard both check again and replace it |

Each source uses bounded reads and shows up to 10 recent entries. Uncertain tickets are read by state, so newer healthy tickets do not hide them, and the inbox shows at most 100 entries. Role removals list every stopped removal: `!recovery removals` shows 10 at a time with each one's command, and `next` goes on to older ones until the last. Event reminder deliveries without a post, suggestion cards waiting for a channel, level rewards, moderation case and log recovery, backup restore items and dashboard requests are not included. Their own status commands and sections show them

### Setup presets

A preset sets several existing settings at once as a starting point. Community presets fit a kind of server and never overlap security levels, so any community preset pairs cleanly with any security level. Applying any preset on a fresh server leaves zero features needing setup

| Command                          | Behavior                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `!preset list`                   | List the presets and how many settings each would change now                                                                  |
| `!preset show <name>`            | Count the settings the preset would change and the automod rules it would add or update now, with the code that confirms them |
| `!preset show <name> all [next]` | List each change from its current value, ten to a page                                                                        |
| `!preset apply <name>`           | The same as `show`                                                                                                            |
| `!preset apply <name> <code>`    | Apply the preset whose changes were shown. The reply counts what changed                                                      |
| `!preset help`                   | Show syntax                                                                                                                   |

| Preset     | What it sets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gaming`   | Leveling on with 20 XP per message, a 60-second cooldown, stacking role rewards and in-channel level-up messages, events on with discussion threads, member profiles on with a 30-second cooldown, giveaways on, personal reminders on with 15 per member and analytics on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `support`  | Tickets on with 90 days of ticket history and a private `support` starter category (two intake questions, added only when absent), help desk reply reminders at 12 hours, personal reminders on with 10 per member, analytics on and leveling off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `creator`  | Events on with discussion threads, giveaways on, member profiles on with a 60-second cooldown, leveling on with 10 XP per message, a 120-second cooldown, stacking role rewards and reward-only in-channel level-up messages, personal reminders on with 10 per member and analytics on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `relaxed`  | Manual moderation and appeals on, automatic warning timeouts off, automod on and enforcing without checking webhook and bot messages, security on and enforcing with join-burst detection off, passive alt-account screening at 12 hours (log only), new-member probation off, automod rules that delete spam at 8 in 10 seconds, lookalike links and dangerous file attachments, and lockdown invite-pause preparation on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `balanced` | Manual moderation, appeals and automatic warning timeouts (3 warnings in 30 days for 1 hour) on, automod on and enforcing without checking webhook and bot messages, security on and enforcing, join-burst detection at 10 joins in 30 seconds pausing invites without DEFCON 2, passive alt-account screening at 24 hours (log only), 15-minute new-member probation deleting links and invites, automod rules deleting spam (6 in 10 seconds), repeats (4 in 30 seconds), single-message mentions (6), mention floods (12 in 30 seconds), lookalike links, dangerous attachments and raid waves (4 accounts in 20 seconds) plus 10-minute timeouts for channel bursts (4 channels in 15 seconds), and lockdown pausing invites and member DMs                                                                                                                                                                                        |
| `strict`   | Manual moderation, appeals and automatic warning timeouts (2 warnings in 30 days for 6 hours) on, automod on and enforcing including webhook and bot messages, security on and enforcing, join-burst detection at 5 joins in 30 seconds with DEFCON 2 and invite pause, alt-account quarantine (1 hour) for accounts under 72 hours or without an avatar, 30-minute new-member probation timing out links, invites, attachments and forwards for 10 minutes, automod timeouts for spam (5 in 10 seconds, 10 minutes), single-message mentions (5, 10 minutes), mention floods (8 in 30 seconds, 10 minutes), lookalike links (15 minutes), channel bursts (3 channels in 15 seconds, 30 minutes) and raid waves (3 accounts in 20 seconds, 15 minutes) plus rules deleting repeats (3 in 30 seconds), link floods (5 in 30 seconds) and dangerous attachments, and lockdown pausing invites, pausing member DMs and ending live stages |

- A preset changes only the settings in its row and only values that differ. Its automod rules are named `preset-spam`, `preset-repeat`, `preset-mentions-single`, `preset-mentions`, `preset-links`, `preset-lookalikes`, `preset-attachments`, `preset-channel-burst` and `preset-raid-wave`. A missing one is added, and an existing one of the same type gets the preset's action and limits and keeps its channels and exemptions. A rule of that name with another type is left alone
- The `support` preset adds a private `support` ticket category only when no category named `support` exists, so existing categories stay untouched
- Presets never delete rules or other settings and never change channels or roles. A lower security level keeps rules a higher level added, so disable those with `!automod disable <name>` when they are not wanted
- The code confirms exactly the listed changes. If any of those settings changes first, applying refuses, and `!preset show` lists the new changes and code
- Previews need Manage community. Applying needs the server owner or an Administrator, like the automod and security settings, and is refused at DEFCON 1
- Every changed feature gets its own entry in the dashboard's audit log, named `preset <name>` (or `switch` for analytics). The dashboard's Setup presets section shows and applies the same presets

## Ping, AFK, prefix, command rules, reply style, nickname and custom responses

### Prefix

Server owners and members with Manage community change the prefix with `!prefix <value>`, or read it with `!prefix`. A prefix is one to five of these characters: `! $ % & * + , . ? ~ ^ | : / -`. `!prefix` always works, so a forgotten prefix can be recovered. The dashboard can also change it

The bot keeps each server's prefix in memory. A chat change applies at once and a dashboard change with the next command after the bot was told of it. It reads the prefix again once an hour, so a change it missed applies then. If the backend cannot be read, the bot keeps the last known prefix, or `!` when it has none, and tries again after 30 seconds

### Rules for built-in commands

A rule limits where a built-in command works and who can use it, such as `!rank` only in #bot-commands. Server owners and members with Administrator or Manage community manage rules, and the dashboard's Command rules section changes the same rules

| Command | Behavior |
| --- | --- |
| `!commands rule <command> channels #a #b` | The command works only in these channels, replacing the list |
| `!commands rule <command> roles @a @b` | Only these roles can use it, replacing the list |
| `!commands rule <command> channels all` | Remove the channel limit |
| `!commands rule <command> roles all` | Remove the role limit |
| `!commands rule <command> clear` | Remove the rule |
| `!commands rules [next]` | The server's rules, eight to a page |
| `!commands show <command>` | One command's rule |

- A rule names a command as members type it, such as `rank`, `leaderboard` or `level`. A rule on a command covers all its forms, so one on `voice` covers `!voice lock` too. `!rank` and `!level` are separate commands, each with its own rule
- A server has at most 25 rules, and a rule holds up to 500 channels and 250 roles, the same limits as a custom command
- Rules never apply to the server owner or Administrators, or to commands in a DM. A thread or forum post counts as its parent channel. A role rule reads the copy of the member the bot holds
- A refused command answers one line, such as `!rank works in #bot-commands`, at most once per member and command per minute. Help and typo hints still list it
- The DEFCON refusal comes first, and a form DEFCON treats as critical, such as turning a feature off, ignores the rule so it stays in reach. Website pages and room controls cards are not commands, so rules do not limit them

These commands always work and refuse a rule with the reason: `!commands`, `!help`, `!prefix`, `!defcon`, `!security`, `!mod`, `!automod`, `!lockdown`, `!antinuke`, `!jail`, `!appeal`, `!report`, `!logs`, `!alerts`, `!invites`, `!recovery`, `!setup`, `!health`, `!preset`, `!backup`, `!export`, `!ticket`, `!verify`, `!milestone`, `!cleanup` and `!mydata`. A new command stays out of reach of rules until it is added to the limitable list

Rules are kept in memory with the prefix and arrive with the same read, so they add no backend call. A command with no rule looks only in memory. A chat change applies at once and a dashboard change with the next command after the bot applies it, or within an hour if that fails

### Reply style

Status, detail, list and help replies, such as `!suggest show 1`, `!appeal status` or `!suggest help`, have a title and labelled fields or lines. Each server chooses whether they arrive as embeds, the default, or as plain text with a bold title and one bold label per line. Short confirmations and errors are one plain sentence in both styles. A change to a single setting answers with one line that names the setting and its new value, and creating something shows its card. Server owners and members with Manage community change the style with `!replies embed` or `!replies text`, and anyone can read it with `!replies`. The dashboard can also change it

The bot keeps the style with the prefix, so a chat or dashboard change applies like one of the prefix. A DM about a server uses that server's style. In both styles members, channels and roles show as mentions that never notify anyone, and times show in each reader's own timezone

### Bot nickname

Server owners and members with Manage community set the bot's display name in their server. Anyone can show it

| Task                                            | Command                     |
| ----------------------------------------------- | --------------------------- |
| Show the nickname and the last apply result     | `!nickname`                 |
| Set the nickname                                | `!nickname set Neon Helper` |
| Remove the nickname so the bot's username shows | `!nickname reset`           |

A nickname has 1 to 32 characters, with no control characters and no spaces at the start or end. The bot applies it at once and replies with the result. The dashboard can also change it, and the bot applies a dashboard change when it next checks for dashboard work

The bot needs the Change own nickname permission. Without it, Fluxer accepts the request but keeps the old nickname. The bot compares the nickname Fluxer returns with the requested one and reports `Grant Change own nickname to the NeonFlux role` when they differ

The nickname is applied only on an explicit set or reset. If someone renames the bot directly in Fluxer, NeonFlux leaves that name in place until the next change

### AFK

Send `!afk` to set the reason `Away`, or `!afk Lunch` for a custom reason of up to 200 UTF-16 code units. Sending it again updates the reason. The member's next message or reply in the server, including any other command, clears it

When a message mentions away users, the bot lists up to five of their reasons, excluding the author. A channel hears about the same away member again after five minutes, or at once when they went away anew. The backend keeps only active statuses and no message history, and a status is deleted when the member leaves the server. If the backend is unavailable, setting reports that the status could not be confirmed

### Custom commands and autoresponders

The server owner and members with Administrator manage definitions with `!custom` and `!auto`. Quote text that contains spaces and escape a quote with a backslash. The curly quotes that phones and Macs type count as straight ones around an argument in every command, and stay as they are inside one. A definition made while its module is off says so with the command that turns it on, and an existing custom command gets no typo hint while custom commands are off

```text
!custom create rules text "Read the rules, {args|everyone}"
!auto create greeting exact "hello" embed "Welcome" "Hello {user.name}" "#3d66b8"
```

The first responds to `!rules` with "Read the rules, everyone" and to `!rules Alex` with "Read the rules, Alex". The second responds to messages equal to `hello`, ignoring case

| Task                                        | Command                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Inspect or list                             | `!custom show rules`, `!custom list`                                                           |
| Replace the response                        | `!custom update rules response text "..."` or `response embed "Title" "Description" "#3d66b8"` |
| Restrict channels or roles                  | `!custom update rules channels #general #help`, `roles @Member`, or `channels all` to clear    |
| Set the cooldown                            | `!custom update rules cooldown 30`                                                             |
| Enable or disable one definition            | `!custom enable rules`, `!custom disable rules`                                                |
| Turn the module on or off                   | `!custom module on`, `!custom module off`                                                      |
| Delete                                      | `!custom delete rules`                                                                         |
| Change an autoresponder trigger or priority | `!auto update greeting trigger contains "hello"`, `!auto update greeting priority 10`          |
| Try a text without posting it               | `!auto test hello there`                                                                       |

Use `!auto` in place of `!custom` for autoresponders. `!custom help` shows the common forms and `!custom help all` the rest

- Names use 1 to 32 lowercase letters, digits, underscores or hyphens. Built-in command names, including `help`, `health` and `setup`, are reserved, except the DM-only `mydata`. The [short moderation words](#short-commands), such as `ban`, are free, and a custom command with such a name answers instead of the word. So are `previews` and `report`, the names of commands added later, where a custom command answers instead of the built-in one
- A server stores up to 100 definitions across both kinds
- Triggers are 1 to 200 code units and match with `exact` or `contains`, ignoring case and the spaces around the
  message. Messages that start with the server's prefix never trigger autoresponders
- When several autoresponders match, higher priority wins (-100 to 100, default 0), then `exact` before `contains`, then name order. A message gets at most one response
- `!auto test <text>` checks the rest of the message as if the member had sent it in this channel with the member's roles, and replies with the autoresponder that would answer, a better match that is cooling down for the member, or that none answers. It sends nothing, starts no cooldown, stores no text and writes no audit entry. Its sample is read like other command words, so quotes group words and are not part of the text
- A category does not count as a channel, since no message is ever in one
- Scopes accept up to 500 channels and 250 roles, as many as a server can have, and replies name the first 20 of each and count the rest. When both are set, the message must be in an allowed channel and its author must hold an allowed role
- Cooldowns default to 5 seconds per definition and user and accept 0 to 3600. Setting 0 also ends a wait that is
  already running
- The text a member types for `{args}` is cut so that the answer fits its limit
- Text responses are 1 to 2000 code units. Embeds have a title of up to 256 and a description of up to 4000 code units, with an optional `#RRGGBB` color
- Placeholders are `{user.name}`, `{user.id}`, `{user.mention}`, `{channel.id}`, `{server.id}` and `{args}`. `{args}` is what the member types after a custom command and stays empty when they type nothing, unless it carries a text for that, as in `{args|everyone}`. Autoresponders have nothing to fill it with. Unknown placeholders are rejected

A member who sends a custom command that still cools down for them reads once when it answers them again.

A response is reserved before it is sent. A failed or uncertain send still uses that message and cooldown, and nothing is resent. The bot looks up the author's membership and roles only when a definition could reply, from its member copy when it holds one, so a message that matches nothing needs no member lookup for responses

## Moderation, protections, DEFCON and appeals

Moderation needs the server owner, an Administrator or a configured staff role, and a staff role's actions need the real Fluxer permission unless a server turned on [bot-only rights](#bot-only-staff-rights). Assign staff roles per area with `!mod staff moderation|cases|automod|security|appeals @role...`, or clear them with `none`. Changing configuration needs the owner or an Administrator. Native actions also need the bot's native permission and a higher role than the target. The bot refuses destructive actions against itself, the owner, Administrators and members with a higher role. Staff can act on another bot, such as a rogue one, within the same rules

A reason or appeal text is the rest of the command and needs no quotes, as in `!warn @user don't post invite links`. An action's reason is optional, and a case without one shows `No reason given`. Correcting a reason, watchlist entries and appeal decisions still need text. Reasons are limited to 512 code units and appeal text to 2000. Durations are whole numbers with the units `s`, `m`, `h`, `d` or `w`, in any case, combined from largest to smallest without spaces, such as `90s` or `1h30m`. A fraction or a sign, as in `1.5h`, is refused, and milliseconds are accepted only when the total is whole seconds

### Moderation and cases

| Task | Command |
| --- | --- |
| Warn, with a DM to the member | `!warn @user [reason]` |
| Kick, ban or unban, with a DM to the member on a kick or ban | `!kick @user [reason]`, `!ban @user [reason]`, `!unban <user-id> [reason]` |
| Ban temporarily | `!ban @user 1d [reason]`, `!tempban @user 1d [reason]` |
| Time out, with a DM to the member, or remove a timeout | `!mute @user 10m [reason]`, `!unmute @user [reason]`, or `!timeout` and `!untimeout` |
| Delete up to 100 recent messages of a member, or of everyone after confirmation | `!purge 20 @user [reason]`, or `!purge 20 [reason]` and then the same message with `confirm` added |
| Set slowmode, `off` or 0 to clear | `!slowmode [#channel] 10s [reason]` |
| Stop or allow posting in one channel | `!lock [#channel] [reason]`, `!unlock [#channel] [reason]` |
| Turn manual sanctions on or off, or inspect | `!mod module on\|off`, `!mod status` |
| Erase one case's narratives (owner) | `!mod erase <case>` |
| Choose or clear the role whose members may view private cases on the website (owner) | `!mod private-role @role\|none` |
| Keep cases for 1 to 3650 days, or until erased (owner or Administrator) | `!mod retention <days>\|keep` |
| Time out a member after repeated warnings (owner or Administrator) | `!mod warn-limit <warnings> <days> <length>`, `!mod warn-limit on\|off` |
| List or show cases | `!cases [@user or user ID] [next]`, `!warnings` as the same list, `!case <number>` |
| A case's reason changes and voiding, ten to a page | `!mod history <case> [next]` |
| Correct a reason or void a warning | `!mod reason <case> <new reason>`, `!mod void <case>`. Only a warning can be voided |
| Check an action with an unknown outcome | `!mod recover <case>` |
| Set the staff log channel | `!logs channel #channel\|off` |
| Inspect staff log delivery | `!logs status`, `!logs list [next]`, `!logs show <case>` |

#### Short commands

The words people know from other bots run the action they stand for: `ban`, `tempban`, `unban`, `kick`, `warn`, `mute`, `tempmute`, `unmute`, `timeout`, `untimeout`, `purge`, `slowmode`, `unjail`, `case`, `cases` and `warnings` as `!mod`, and `lock` and `unlock` as `!security`. `!mod mute`, `!mod unmute` and `!mod tempban` work too. `!jail @member` jails, while every other `!jail` form sets jail up. The permission checks, reasons, case records and DEFCON class are those of the full command, also in a DM

- A length may come before the member, as in `!ban 7d @user spam`, and a purge may name the member before the count
- As a reply to a message, an action without a member is for the message's author, and `!cases` lists that author's cases. The answer names the member, and the case keeps a link to the message, which `!case <number>` shows and erasing the case removes. A named member always wins, and the case keeps the link only when that member wrote the message. In a reply a number shorter than 15 digits is text, as in `!warn 3 strikes`. A purge never takes its member from a reply, and a webhook's message names nobody
- `!lock`, `!unlock` and `!slowmode` without a channel act on the channel they are sent in
- `!mute` needs a length, and `!tempban` refuses to run without one
- A server's own custom command with such a name answers instead while it and the custom command module are on. The names come with the prefix read, so a message costs no request of its own for this, and a custom command changed in chat or on the dashboard counts from the next command. While the last read failed, no word runs, so a server's own command is never replaced by an action
- The words answer only while manual moderation is on, since another bot may use them until then. An Administrator who sends one while it is off reads once an hour how to turn it on, and nobody else gets an answer. In a DM they work like `!mod`
- A word whose text cannot be read is explained to members who can use some moderation command. For everyone else it stays unanswered. A typo such as `!wran` gets the usual hint for staff

Timeouts allow up to one year, temporary bans one minute to two years and slowmode 0 to 21600 seconds. When Fluxer does not confirm a slowmode change, NeonFlux reads the channel once and records the case as done if the new slowmode is there. Otherwise the case stays not confirmed, and the change is never sent again. To link a sanction or reversal to an earlier case, put `case <case-number>` before the reason, as in `!unban @user case 12 Appeal approved`. A purge names a member next to the count, as in `!purge 20 @user [reason]`, and then deletes at once. Without a member, NeonFlux only replies with what a purge of everyone would do and the same message with `confirm` added. A final `confirm` is not part of the reason, and stays in the command when the member typed it. Sending that within 2 minutes of its preview, from the same person in the same channel, deletes up to that many of the newest messages before it from every author. It skips the purges staff sent in the channel, member purges included: their commands, and the previews, results and errors NeonFlux answered with. A purge refused for NeonFlux's missing permission or by the backend, and its reply, are skipped too. A command NeonFlux could not read, or one from someone without Manage messages or whose permission check failed, counts like any other message, and so do the purge messages older than the last 20 or 10 minutes NeonFlux remembers. A confirm typed before NeonFlux showed its preview only previews. A purge of a member is not affected by any of this and deletes that member's newest messages among the channel's newest 500, which NeonFlux reads in five requests, so one command never reads a channel's whole history. A confirm after a preview that could not be sent, or with no preview before it, only shows a new preview, and a purge works only in a server channel. A ban is temporary when the word after the member is a length, written as the duration rule above describes. Otherwise any reason must start with a letter, and `!ban @user` alone is a permanent ban. Anything else, such as a number, a fraction, quotes or an emoji, is refused with the accepted form shown, instead of becoming a permanent ban, and a reason that begins with a number can start with a word, as in `after 3 strikes`. The reason after a `case <n>` link follows the same rule, and a length later in the reason, as in `spam for 7d`, is not read. The reply says whether a ban is permanent, and how long a ban, timeout or quarantine lasts

A list shows its first page, and the same command followed by `next` shows the page after the last one shown in that channel, as each page's `Next` line says. This also holds when the pages arrive by DM, so `next` is sent where the list was sent

Case lists and details, case history, recovery checks and watchlist reasons answer in the channel where they were asked when it is a staff channel, after a fresh read of the channel and the reader's permissions. A staff channel is one only members allowed that answer can view: The everyone role cannot, no member overwrite other than NeonFlux's own shows it, and every role it shows holds Administrator or is a staff role for that answer, case readers for cases and security staff for the watchlist. Let NeonFlux into a staff channel with a member overwrite for NeonFlux itself, not for its role, since Fluxer does not mark a role as the bot's own and a role NeonFlux holds counts like any other role members may hold. A recovery check needs every such role to be staff for each area the check may read, since the bot cannot tell beforehand which one the case needs: Case readers, moderation staff and security staff for `!mod recover` and `!logs recover`, and moderation and security staff for `!security recover`. A thread counts as its parent channel. From any other server channel they go to the reader's DM, and the channel gets `Details sent by DM, since members who may not read them can see this channel`, since a reason posted to members cannot be taken back. Appeal text always goes to DM. Staff log posts show the action, member, actor, result, reason and, for a timed action, its duration. A log post that was not confirmed is never sent again and stays marked as not confirmed in `!logs show <case>`. `!logs recover <case>` is the same as `!mod recover <case>` and checks the case's action, not the post

A warning, timeout, kick or ban sends the member a DM titled with the action and the server, such as `Banned from <server>`, with the reason or `No reason given`, how long it lasts and the case number. It offers the appeal commands only while appeals are on. A kick or ban notice goes out right before the action, since a member who left may not be reachable, and a warning or timeout notice right after it succeeds. A quarantine sends no notice, since it targets suspected raiders, and bots get none. Each notice is sent at most once, and the staff reply says whether it arrived, could not be delivered or is not confirmed. Every sanction stands even when its notice cannot be delivered, and a DM that does not answer holds the action back for at most 5 seconds

The dashboard's [Private cases](WEB.md#cases) section shows cases, appeals and member history to the server owner and to members holding the private data role, which only the owner sets. Administrators also need the role, and staff roles do not grant it. Each view on the website waits for an access check that the bot answers with its own fresh read of the viewer's server membership, roles and the server's owner. A passed check serves views for two minutes. The website records every view in its audit log, and the chat rules above stay unchanged

Cases and closed appeals are kept until erased, unless the owner or an Administrator chooses a period with `!mod retention <days>` or on the dashboard. A period counts from a case's creation and from an appeal's closing, and a change applies to stored cases and appeals too. Records still in recovery or with an appeal stay until resolved. `!mod erase` replaces a case's narratives with an audit marker

### Warning limit

The warning limit times a member out automatically after repeated warnings. It is off by default, also on servers that existed before it. `!mod warn-limit on` turns it on with the values set earlier, at first 3 warnings in 30 days and a timeout of 1 hour. `!mod warn-limit 5 14 2h` sets the values and turns it on, with 2 to 20 warnings, 1 to 365 days and a timeout of up to a year. `!mod warn-limit off` stays available at DEFCON 1. `!mod status` shows the limit, and the dashboard's **Warning limit** form changes the same settings

Manual and automod warnings both count once they are recorded as succeeded. A voided warning does not count, and neither does one that failed or has an unknown outcome. An erased warning still counts, since erasing removes its text and not the warning. A case removed by [case retention](#moderation-and-cases) no longer counts, so a retention period shorter than the limit's days shortens the limit's reach

Only a new warning is checked. Changing the limit or turning it on acts on nobody by itself, and warnings from before it was on count at the member's next warning

Reaching the limit opens one case with its own number, a reason such as `Automatic: 3 warnings in 30 days` and a link to the warning that reached it. It posts to the staff log, sends the member the normal notice and shows in `!mod list`, where it reads as `Automatic`. `!mod show` names `Automatic, warning limit` as who opened it, and the staff log shows NeonFlux. It can be reversed with `!mod untimeout` and appealed like any timeout. Warnings before that case never count again, so the member starts again from zero. Voiding a warning later does not undo the case

No timeout happens in these cases, and the case logs the reason instead:

| Reason ends in | When |
| --- | --- |
| `(watch only)` | Automod mode is `dry-run`, also while the automod module is off, since the limit follows the mode that automod enforcement follows. `!automod mode enforce` lets it act |
| `(protected member)` | The member is the owner, an Administrator or holds a staff role |
| `(NeonFlux could not act)` | NeonFlux lacks the permission to time out members, ranks below the member or could not read the member's current timeout |
| `(a longer timeout stays)` | The member's current timeout ends at or after the new one would, so it stays as it is |

Such a log case also starts the member again from zero, so one member is not logged at every further warning. A timeout that fails or stays not confirmed is seen in the staff log and is never sent again. DEFCON does not stop the limit, as it does not stop automod. When NeonFlux cannot read the member or reach the backend at that moment, it opens no case, and the member's next warning checks again

### Member reports

Members report a message to staff with `!report`. Reports are off until the owner or an Administrator chooses a staff channel

| Command                                               | Behavior                                                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!report [reason]`                                    | Report the message it replies to. A member can also put a message link before the reason instead of replying                                                                       |
| `!report help`                                        | Show both ways to report. `!report help all` lists the staff forms                                                                                                                 |
| `!report status`                                      | Show the staff channel, the limit, open reports, reports not shown to staff yet and how many members are blocked, for moderation staff                                             |
| `!report channel #channel\|off`                       | Choose the staff channel, which turns reports on, or turn them off, for the owner and Administrators. A channel that members other than staff can read is refused, since a card names who reported |
| `!report limit <1-20>`                                | Set the reports a member can send per hour, 5 by default, for the owner and Administrators                                                                                         |
| `!report block @member` and `!report unblock @member` | Ignore a member's reports or take them again, for moderation staff, up to 500 members                                                                                              |
| `!report blocks [next]`                               | List the blocked members, 10 per page                                                                                                                                              |

A DM to the bot that starts with a message link is a report too, with or without `!report` before it. The link names the server, so it needs no `--server`. A DM without `!report` first answers the member's open ticket question, when there is one. The reporter must be able to see the message's channel and its history, and a link to any other channel gets the same answer as one to a message that does not exist

**Privacy:** The bot deletes a report command first and works on it afterwards. The deletion stays out of message logs, and the audit entry it makes on Fluxer has the plain reason `Command cleanup` and stays out of NeonFlux's audit log posts. The reporter is answered by DM. When Fluxer refuses the DM, the bot posts a note in the channel that says only whether it worked, never that it was a report, and deletes it after 10 seconds. Without Manage messages the report still arrives, and the DM asks the member to delete the command. A `!report` that names no message is hidden as well, since it may name someone. A report command is also hidden, and not taken, when automod acted on its words. While reports are off nothing is deleted, and the bot says that the server takes none

**Own command:** A server's own custom command named `report` answers instead of every `!report` form in the server while it and the custom command module are on, and nothing is deleted. Reports by DM still work then, and staff change the settings on the dashboard. Rename the custom command to use `!report`

**Staff card:** Each reported message has one card with its text of up to 1,000 characters, a link, the author, the newest five reporters with their reasons, the count of all reports and how many cases `!mod cases` lists for the author. Another report of the same message updates that card, and a card staff deleted is posted again. Another report of a message marked handled opens the report again with a new card. With text replies, a card that would not fit one message quotes less of the message and of the reasons

**Staff channel:** Neither `!report channel` nor the dashboard accepts a channel that members other than staff can read. It decides that as [a lockdown](#server-wide-lockdown) does, from every role that sees the channel, and also counts the roles `!mod staff` names. A channel chosen before that fails the check keeps working. The bot checks again from memory before each card whether everyone can read it, since permissions change later. In a public channel it posts no card and adds no reporter to an old one. The report is kept without a card, and so is one whose card could not be posted. The reporter reads that staff could not be reached and should be told directly. Staff see it in three places:

- The reports section says it needs setup on the dashboard's home, in `!setup` and in `!recovery` while a report waits
- The permission check, `!health`, `!recovery` and `!report status` name a channel that members other than staff can read
- `!report status` counts the reports not shown to staff yet

Waiting reports get their cards when the staff channel's own permissions change, when another channel is chosen, or with the next report that reaches staff

| Reaction | Action |
| --- | --- |
| 🗑️ | Delete the message |
| ⏳ | Time the author out for 1 hour |
| ✅ | Mark the report handled |

🗑️ and ⏳ run the same path as `!mod` with its fresh reads, permission, staff role, rank and DEFCON checks, need manual moderation, and open a case of the author whose reason is `Reported message, report #<number>`, which the member can read and which names nobody. ✅ needs Manage messages and the moderation staff role. A reaction that cannot be followed is taken back, with a note that explains it and goes after 10 seconds. Each action works once per card, and both can be used on one. Reactions work only in the current staff channel

**Reports about staff** are refused: The owner, members with Administrator, Manage community, Manage messages, Moderate members, Kick members or Ban members, and members with a role of any NeonFlux staff class. The accused could read the card and see who sent it, so the reporter is told to talk to the owner or another member of staff. Reports of one's own messages, of NeonFlux's messages and of system messages are refused too

Reports pass DEFCON 2, since they matter most during trouble, and pause at DEFCON 1. Members who are timed out or jailed cannot report. A report is deleted 30 days after its last one. `!mydata` shows and deletes the reports a member sent. The author of a reported message sees its text and count there, without who reported it

### Automod

Automod starts disabled in `dry-run` mode, called watch only in every reply, which records findings without acting. Create rules, check them, then switch to `enforce` and turn the module on

```text
!automod create repeated repeat log
!automod create prohibited words warn "literal phrase"
!automod create links domains delete "example.org"
!automod mode enforce
!automod module on
```

| Task | Command |
| --- | --- |
| List or show rules | `!automod list [next]`, `!automod show <name>` |
| Change a setting | `!automod update <name> action\|threshold\|window\|duration\|priority\|domain-mode <value>` |
| Replace, add or remove patterns | `!automod update <name> patterns "first" "second"` or `patterns none`, and `patterns add\|remove "first" "second"` |
| Set scope or exemptions | `!automod update <name> channels\|exempt-channels\|exempt-roles <mentions or IDs>...\|all` |
| Enable, disable or delete a rule | `!automod enable\|disable\|delete <name>` |
| Change the module or mode | `!automod module on\|off`, `!automod mode dry-run\|enforce`, `!automod status` |
| Check webhook and other bots' messages | `!automod bots on\|off` |

Rule types are `spam`, `repeat`, `mentions`, `mention-rate`, `link-rate`, `channel-burst`, `attachments`, `raid-wave`, `words`, `domains`, `invites` and `deceptive-links`. Actions are `log`, `delete`, `warn` and `timeout`. Spam defaults to 8 messages in 10 seconds, repeat to 3 in 30 seconds, mentions to 5, channel-burst to 4 distinct channels in 15 seconds and raid-wave to 4 distinct accounts in 20 seconds. Thresholds allow 1 to 100 (at least 2 for `channel-burst` and `raid-wave`), windows 1 to 300 seconds and priority -100 to 100. A server holds up to 100 rules, since every message is checked against all of them. Each rule holds up to 1000 patterns of up to 200 code units, and a server's rules hold up to 2000 patterns together, so long lists can be built across several `patterns add` commands. A rule's channels and exempt channels hold up to 500 channels each and its exempt roles up to 250 roles, Fluxer's channel and role limits per server, so no list is too short for a real server. Honeypot channels and each area's staff roles hold as many. Separate the mentions or IDs in a command with spaces or commas, and set a list longer than one message holds on the dashboard, where several can be pasted at once. `!automod show` and other replies name the first 20 patterns, channels or roles of a list and count the rest, and the dashboard lists them all

`mentions` limits the mentions in one message, counting `@everyone` and `@here` as mass mentions. `mention-rate` and `link-rate` add up a member's mentions or links across their messages in the window, so spreading them over several messages does not get around the limit. They default to 10 mentions and to 6 links in 30 seconds. Each mentioned user and role counts once, `@everyone` and `@here` count as mentions and each web address counts as one link. `channel-burst` catches one account spraying messages across many channels in a short window. `attachments` inspects attachment filenames (resisting trailing dots, spaces and invisible characters), blocking high-risk executable, script and disk-image extensions plus any listed extensions in `block` mode or allowing only listed extensions in `allow` mode. `raid-wave` catches multiple accounts posting identical normalized text or attachment content hashes in a short window, targeting coordinated sleeper-alt spam waves. Automod inspects forwarded message snapshots (`messageSnapshots`) alongside regular message text, mentions and attachments, and `repeat` and `raid-wave` hash attachment content hashes as well as text. Edits add nothing, and rolling counts are kept only while a matching rule is enabled

Patterns are literal text, not scripts or regular expressions. A `words` pattern matches whole words after stripping invisible zero-width and direction-override characters, so `ass` catches `you ass!` but not `class`. A `*` at the start or end lifts that edge, so `cat*` also catches `cats`, `*cat` catches `bobcat` and `*ass*` matches inside any word. A `*` anywhere else is literal, and a pattern of only `*` marks is refused, since it has no text to match. Words in scripts written without spaces, such as Chinese, Japanese and Thai, match inside text. Matching ignores case and compatibility forms, so fullwidth `ＢＡＤ` matches `bad`. Domain `block` mode matches listed hosts and their subdomains, and `allow` mode flags any other host. The bot never visits a URL. Staff and exempt roles and channels are never sanctioned. A message gets at most one automated sanction across automod and security. When NeonFlux lacks the permission or role position to act on the author, an enforcing rule or honeypot logs the case instead

A filter that acts wins over one that only logs, whatever their priority, and a message that was only logged is still judged by the filters that act after an edit. Only a catch that acts keeps a command in the message from running. `timeout` deletes the message as well, and so do probation and honeypots. When the member is timed out already or may not be timed out, the message is still deleted where NeonFlux may do that. A member's further catches by one rule within its window join the case the first one opened, which counts them, and are deleted without a case or log post of their own. Warnings and new timeouts always open a case. An automatic deletion uses the permissions the evaluation read, so it costs one request

`invites` rules and new-member probation leave Fluxer invites to the server itself alone. The bot looks the code up in Fluxer, remembers a known one for an hour and one that led nowhere for a minute, looks up at most 60 a minute, and passes the codes that lead to the server with the message. A failed lookup, or a message with more than three different codes, counts as an invite to elsewhere

The author of a message that a filter or probation deleted gets a DM with the kind of filter in plain words, the channel and the case. It is sent once in 10 minutes at most, not beside a notice or timeout of the same time, and never for raid waves or honeypots. Warnings and timeouts by a filter name its kind the same way

A host ends at Markdown marks and quotes, so bold, struck through, spoilered and quoted links match like plain ones. `repeat` compares text, files and stickers, and a message with none of them never counts

`deceptive-links` flags three things: A masked link whose label names another address than the one it opens, such as `[discord.com](https://example.net)`, with or without a title behind the address, a link whose user name or password reads as an address, such as `https://discord.com@example.net`, and a link to a host that imitates a protected domain. A host imitates one when any of these holds:

- A part of its name mixes Latin letters with Greek, Cyrillic or Armenian ones, or consists only of lookalike letters under a Latin ending, so a Russian word under `.рф` passes
- It looks the same as a protected domain or is one changed, added, removed or swapped letter away from it
- It writes a protected domain in front of more of the host, such as `paypal.com.example.net` or `login.paypal.com-example.net`
- Its registered name reads as a built-in brand under an ending the owner does not run, such as `discord.example`, `disc0rd.example` or `pay-pal.example`
- It joins a built-in brand with a lure word, such as `paypal-refund.example` or `discordnitro.example`. The lure words are login, signin, password, verify, verification, secure, security, account, recovery, support, appeal, copyright, refund, billing, payment, invoice, wallet, gift, giveaway, nitro, premium, reward, promo, claim, drop, trade, tradeoffer, staff, moderator, official and com. A name that also holds bot, bots, api, sdk, js, py, wiki or guide passes as a tool or guide about the brand. The word steam, beside the two Steam domains, counts only in a name with a hyphen, since real fan sites use it

The protected domains are fluxer.com, fluxer.app, fluxer.gg, discord.com, discord.gg, steamcommunity.com, steampowered.com, paypal.com, github.com, google.com, youtube.com and twitch.tv, plus the rule's patterns, such as `!automod create lookalikes deceptive-links delete "example.org"` for a server's own site. The built-in brands are the names of these twelve, and the brand checks do not apply to a rule's patterns. A domain in the rule's patterns and its subdomains always pass, so a server can allow a site that uses a brand's name, such as `discord.st`. A protected domain and its subdomains always pass. So do other domains the owners run, such as discord.gift, discord.new, paypal.me, github.io, youtu.be and Google's country sites, and the fan sites discord.me, discord.bio and discords.com. Only the country sites in the owner table pass, so `paypal.nl` and `youtube.ca` are flagged unless the rule's patterns name them. A country ending passes on a rule's own pattern, such as `example.org.uk`, but not on a built-in domain. Names under `.local`, `.localhost`, `.internal` and `.lan` skip the brand checks, and protected domains shorter than six characters only match an exact lookalike. A label names an address when it has a scheme or `www.`, when its domain is protected, run by a protected domain's owner or imitates one, or when the whole label is a lowercase bare address with a common web ending and a subdomain or a path, so `file.txt`, `discord.js`, `socket.io` and `Battle.net` are not read as addresses. A code file ending without a path, as in `google.ts`, is not read as one either. A label and a link match when they name the same host, one is a subdomain of the other or both belong to one owner, and a bare label also matches another subdomain of its registered domain. On public hosting such as github.io, githubusercontent.com, discordapp.com, netlify.app and pages.dev anyone can publish, so a link there matches only a label naming that exact host or the hosting itself. A tenant of an owner's own hosting, such as github.io, passes without a label unless its name mixes scripts or puts a protected domain in front, and a tenant of other hosting gets every check, so `paypal-login.netlify.app` is flagged. The lookalike letters, lure words and owner domains come from small built-in tables, not an online lookup

Automod skips messages from webhooks and other bots until `!automod bots on`, so a leaked webhook could otherwise post freely. With it on, automod checks them like member messages, except that they have no member to warn or time out: `warn` only logs and `timeout` deletes the message. Role exemptions and honeypots do not apply to them, and NeonFlux never checks its own messages. While it is off, these messages cost no backend call. The bot learns the setting when the server starts and from each member message, so a change made on the dashboard applies from the server's next member message

### Security

Security starts disabled in `dry-run` mode, called watch only in every reply. Join-burst detection, honeypot channels and the watchlist each need their own switch as well as the security module. They use events seen on the server, not an outside reputation service

| Task | Command |
| --- | --- |
| Quarantine or release a member | `!security quarantine @user 10m [reason]`, `!security release @user [reason]` |
| Lock or unlock a channel | `!security lock\|unlock #channel [reason]` |
| Configure join bursts | `!security joins threshold <2-100>`, `window <1-300 seconds>`, `module on\|off`, `raid-mode off\|defcon2`, `pause-invites on\|off` |
| Configure alt-account join guard | `!security alt module on\|off`, `age <hours>`, `avatar on\|off`, `spammer on\|off`, `evaders on\|off`, `names on\|off`, `action log\|quarantine\|jail`, `duration <length>` |
| Configure new-member probation | `!security probation module on\|off`, `window <minutes>`, `links\|invites\|attachments\|forwards on\|off`, `action log\|delete\|timeout`, `duration <length>`, `exempt-roles @role...\|none` |
| Manage the watchlist | `!security watchlist add\|update @user <reason>`, `show\|remove @user`, `list [next]`, `module on\|off` |
| Manage honeypot channels | `!security honeypot add\|remove #channel`, `list`, `module on\|off` |
| Inspect open recovery | `!security recovery list [next]`, `!security recover <case>` |
| Configure the module | `!security module on\|off`, `!security mode dry-run\|enforce`, `!security status` |

Quarantine, release, lock and unlock link an earlier case with `case <case-number>` before the reason, like moderation sanctions. Join bursts, honeypot posts, watchlist joins (which expire automatically after 365 days), alt-account join flags, new-member probation catches and coordinated raid waves create cases classified as `join-burst`, `honeypot`, `watchlist`, `alt-guard`, `probation` or `raid-wave`. Review them with `!mod list` and `!mod show`. Alt-account screening uses only server-local, zero-REST Fluxer signals (snowflake account age, default avatar, Fluxer spammer flag, suspicious or lure handles and 7-day in-memory server-local recent ban or jail lookalike names via `guildBanAdd`/`guildBanRemove`), never contacts external reputation services, never correlates across servers and never sends unsolicited DMs to flagged accounts. Active join bursts also suppress DM welcome greetings automatically, and optional `pause-invites on` pauses server invites natively (`INVITES_DISABLED`) during enforced bursts when NeonFlux holds Manage community. The case of a burst says that invites are paused or why not, and that DEFCON went to 2. A pause Fluxer did not confirm also posts a note in the staff log channel. A watchlist case names the command that shows the reason, which only security staff may read. The names of banned and jailed members are forgotten at a restart, when the member is unbanned or released, and never count against the member they belong to. A jailed member who rejoins is not jailed again with a new length

Quarantine is a native timeout. A longer existing timeout is kept. Lock changes only the everyone role's Send messages,
Send messages in threads, Create public threads and Create private threads permissions in that channel, so members can
neither post in the channel or its threads nor start new threads. Fluxer lets a bot lift a denial only of permissions it
holds in that channel, and a denial for everyone takes them from NeonFlux too. A lock therefore denies only the thread
permissions NeonFlux holds server-wide, its reply names any that stay open, and it first allows NeonFlux itself those
permissions in the channel unless NeonFlux is an Administrator. Unlock leaves that allow in place. Unlock restores
exactly the permissions its lock changed and that are still denied, as they were, and keeps later changes, also when
staff opened the channel in Fluxer meanwhile. A new lock then replaces the old record. Other role or member grants
can still let people speak. A thread has no permissions of its own, so locking or unlocking a thread replies with its
parent channel to lock instead

### Server-wide lockdown

`!lockdown` stops posting across the server at once. It starts on no channel until staff run it

| Task | Command |
| --- | --- |
| Start or lift it | `!lockdown on [reason]`, `!lockdown off [reason]` |
| See how far it got | `!lockdown status` |
| Leave a channel out of the next one | `!lockdown exempt add\|remove #channel`, `!lockdown exempt list [next]` |
| End live stages when stage channels lock | `!lockdown stages on\|off` |
| Pause server invites or member DMs during lockdown | `!lockdown invites on\|off`, `!lockdown dms on\|off` |

The server owner, Administrators and security staff with Manage roles can use it, under the same rule as `!security lock`. `!lockdown on`, `!lockdown off` and `!lockdown status` stay reachable for the owner and Administrators at DEFCON 1. NeonFlux needs Manage roles

A lockdown covers text, announcement, forum, media, voice and stage channels. A voice or stage channel's chat is locked, and members can still join unless `!lockdown stages on` is enabled, in which case locking a stage channel also ends any live stage instance in it via `DELETE /stage-instances/{channel_id}?disconnect_all=true` and disconnects everyone currently in that stage channel. Ending live stages is off by default and needs Manage channels, Mute members and Move members on those stage channels. A channel with no live stage (404) is a no-op, and a refusal to end a live stage logs a warning without failing the channel's chat lockdown overwrite. It leaves out categories, exempt channels, channels only staff can view and channels that already deny every bit, and its reply says how many of each. Before a raid, exempt any staff channel that a role without staff permissions can view, since a lockdown counts it as public. A channel counts as staff only when the everyone role cannot view it and every role that can holds Administrator, Manage community, Manage roles, Manage channels, Manage messages, Ban members, Kick members or Time out members, so a channel shown through a member role is locked, and a ticket shown through a member overwrite is not. Threads follow their parent channel. A channel created during a lockdown is not touched. As with a channel lock, it denies Send messages, and Send messages in threads, Create public threads and Create private threads where NeonFlux holds those server-wide, and it first allows NeonFlux itself those bits in the channel unless NeonFlux is an Administrator. Fluxer's permission order, as Fluxerly documents it and as the SDK's calculation from Fluxer's real data agrees, though Fluxer's own refusal of a post has not been shown live, applies the everyone overwrite first and role and member overwrites after it. A denial for everyone therefore reaches members who have the permission from their roles, including a member role, but a role with its own allow for Send messages in a channel can still post there. A lockdown changes only the everyone role, so the reply counts those channels instead of hiding them

`!lockdown off` gives each channel back only the bits this lockdown changed and that the everyone role is still denied, as they were, so later changes stay. An everyone overwrite that did not exist before and now holds nothing is removed. NeonFlux's own allow goes when it is still exactly what the lockdown set. When `!lockdown invites on` or `!lockdown dms on` was enabled (requiring Manage community), locking adds only the native `INVITES_DISABLED` or `MEMBER_DMS_DISABLED` server toggles that were not already active, and `!lockdown off` restores only the toggles this lockdown itself added. Both settings take effect at once while a lockdown is on. A toggle change that Fluxer refused goes again up to five tries with growing waits, and one whose answer was lost is read once. `!lockdown status` names what could not be paused and what is still paused, also after the lockdown ended, and `!lockdown on` or `!lockdown off` tries that again. A new lockdown takes over what the last one could not give back. The channels never wait for the toggles. A channel a `!security lock` already held keeps that lock after `!lockdown off`, since the lockdown owns no bit there. `!security lock` is refused on a channel the lockdown holds, since the lock would remember the lockdown's denial as the channel's own. A lockdown already on is not changed by the exempt list

The work runs in batches of 20 channels, in the background, and goes on after a restart. A write known not to have gone through, or that Fluxer answered with a 429, goes again on its own up to five tries with growing waits, then fails. If the lockdown is lifted first, a channel an earlier try reached is read and restored, since NeonFlux's own allow may already be there. A write NeonFlux could not confirm stays uncertain and is never repeated on its own, including one that was running when the process stopped, which becomes uncertain after five minutes. `!lockdown status` reads each uncertain channel, up to 10 at a time, without writing, and settles it as done or as failed. A restore counts as done only once NeonFlux's own allow is gone too. Sending `!lockdown on` or `!lockdown off` again repeats failed channels. While the last lockdown holds channels it could not restore, a new one is refused until `!lockdown off` restored them, since only that lockdown's record knows what to give back. `!lockdown status` shows the state and counts and names at most 10 problem channels, and the [recovery inbox](#recovery-inbox) lists them

Start and end each add a `lockdown-change` record to the metadata log's `security` category and a note in the staff log channel, when there is one. A lost note is not sent again. A live test locked and restored a text and a voice channel with existing overwrites, and they matched their start byte for byte, also with the lift after a restart. It has not shown a member really being stopped, or NeonFlux's own allow, since the test bot was an Administrator

### Jail

A jail takes a member's roles and leaves them only the jail role, whose channel overwrites deny View channel, Send messages and Connect everywhere except the jail channel. Taking the roles is the point, since an allow overwrite on another role would beat the jail role's denial. Jail is off until a server sets it up, and a server with no jail costs nothing

| Task | Command |
| --- | --- |
| Make the role and channel and close the other channels | `!jail setup [#channel]` |
| Use a role or channel the server already has | `!jail role @role`, `!jail channel #channel` |
| See setup progress and the channels it could not change | `!jail status` |
| See who is jailed, here in a staff channel or by DM | `!jail list [next]` |
| Turn new jails on or off | `!jail module on\|off` |
| Jail a member, with an optional length and reason | `!jail @member [length] [reason]` |
| Release a member | `!unjail @member [reason]` |

`!jail setup` makes a role called Jailed when none is set and a channel called jail when none is set or named, and finds ones an earlier setup left. A worker then writes the role's denial on every other channel, category included, one at a time from a fresh read, and opens the jail channel to the jail role, moderation staff and NeonFlux while the everyone role's view of it stays denied. A channel the everyone role cannot view gets no denial, since a jailed member holds nothing else that opens it, unless the jail role may view it itself, as in an earlier jail channel. A new channel, or one opened to everyone later, gets the denial 15 seconds after its event while jail is on or anyone is jailed, read from memory, so NeonFlux's own flows finish reading back the channel they made. A change of moderation staff writes the jail channel again, and a role that left the staff keeps what it was given there until someone removes it. A write with an unknown outcome is listed by `!jail status` and never repeated on its own. The next `!jail setup` or start reads each channel first and writes only what is missing. Changing jail needs the owner or an Administrator, and it needs Manage roles and Manage channels for NeonFlux. The jail role must rank below NeonFlux, carry no permissions and not be a staff role, and it cannot change while members are jailed

`!mod jail` is a moderation action with a case, the staff log, the member's DM, `!mod recover` and appeals. It needs moderation staff with Manage roles, or the [jail right](#bot-only-staff-rights), follows DEFCON, and is refused on the owner, Administrators, higher-ranked members and NeonFlux, and when NeonFlux does not outrank every role the member holds, since those could not be taken and given back. A length uses the same units as a timeout, from a minute to a year, and a worker releases the member when it ends. A first jail stores the member's role IDs, then one edit sets their roles to exactly the jail role. A later jail of a jailed member changes only its length or reason and never touches the stored roles. Without a length it removes the end, and the reply says that the jail has no end. The moderator must outrank those roles as for a release, since a short new length is a release soon after. A timeout the member already has is left alone. When NeonFlux holds Move members a confirmed jail also disconnects the member from voice, once. Without it they stay in the voice channel they are in until they leave, and Connect keeps them out after that

`!mod unjail` sets the stored roles back in one edit. A role deleted meanwhile or now ranked above NeonFlux stays out, and the reply and staff log name it. The moderator must outrank the stored roles too, so a low-ranked moderator cannot hand a jailed senior member their roles back. A member who left has no edit, and the record ends. At DEFCON 1 an Administrator can still release. A jail or release with an unknown outcome is never repeated, and both refuse until `!mod recover <case>` has read the member. While a jail's outcome is unknown the member is not held, so nothing sends the edit again, and the role features stay shut. The stored roles end with the release, and neither case keeps them. A reason lives only on the case, so erasing it erases it everywhere

A jail holds when the member leaves. The bot keeps each server's jailed IDs in memory from one read at the start, so an ordinary join or member update costs no backend call. A jailed member who rejoins is set to the jail role right away, and their stored roles stay as they were. Autorole, rules verification, role panels, reaction roles, the role picker, temporary roles, level rewards and the newcomer checklist all skip a jailed member, in the backend as well, since every role they give passes one check. A role someone adds to a jailed member anyway goes again in one edit, which never changes the stored roles and reaches the security log. A temporary role that ends during a jail leaves the stored roles, so the release does not give it back. Turning jail off stops new jails only, and members already jailed stay held, with channels still closed to them. While jailed a member can run only `!help`, `!ping`, `!appeal`, `!mydata` and `!ticket`, since any other command could carry their text out of the jail channel or hand them a room, and everything else gets one line. It reads memory, so nobody else pays for it, and it also covers a jail or release whose outcome is unknown. `!ticket` opens only a private category while jailed, since a public ticket shows its text to the whole server. On the website a jailed member cannot post or change a showcase, change their profile or control a voice room, and can still delete their own showcase. Bot-only rights cannot release a jailed member without the jail right. A jailed member's `!appeal` keeps working in a DM, since it needs no channel, and a jail can be appealed

Jail cannot hold against:

- Roles that rank above NeonFlux, which it refuses to jail in the first place
- A channel created while the bot was down, until the next start closes it
- A member who rejoins while the bot is down, until they next change or rejoin
- A member overwrite someone adds by hand on a channel, which beats the role's denial. That includes the owner's overwrite on a temporary voice room they hid or locked before the jail, until the room goes. `!voice allow` and a room handover refuse a jailed member, and a lock gives a jailed member inside no access
- A public ticket the member already has open, whose member overwrite lets them keep posting where the whole server reads. Close it with `!ticket close <number>`, and a closed one stays closed until the release
- A looking for group room the member belongs to, whose member overwrite keeps View channel and Connect until the room goes. Delete the room or remove that overwrite by hand
- Someone with Manage roles giving a jailed member a role while NeonFlux cannot edit them, such as after it lost Manage roles. The security log shows the failed edit

Deleting the jail role does not remove its overwrites, which stay on every channel in Fluxer and are harmless since nobody holds the role. NeonFlux writes no more for a role that is gone, from a fresh read. Remove the old ones in each channel's settings if they get in the way. `!jail status` says when the role or channel is gone, and `!jail setup` makes new ones

Setup against a live Fluxer server wrote Connect on text, voice and category channels and the jail channel's order as described. Jailing, a timed release and unjailing with the exact roles back, and a role added during a jail being taken away, ran on a real member, with the commands sent by a test script. Rights with no real permission ran for slowmode, lock, unlock and purge, with limits and suspension. A right acting on another member, and a person typing these commands, have not been tried against a live server yet

### Bot-only staff rights

Staff roles normally need the real Fluxer permission for each action, so a hacked staff account can act in Fluxer directly and NeonFlux sees only audit entries. Bot-only rights change that for the roles a server chooses: A staff role with no real permission can act only through NeonFlux, which limits how much it can do. This moves a security boundary, so it is off by default, only the server owner turns it on, and every default refuses

| Task | Command | Who |
| --- | --- | --- |
| Turn it on | `!mod rights on` | Owner |
| Turn it off, also at DEFCON 1 | `!mod rights off` | Owner or Administrator |
| Give a role rights | `!mod rights grant @role <kick\|ban\|timeout\|purge\|slowmode\|lock\|quarantine\|jail>...` | Owner |
| Take rights from a role, also at DEFCON 1 | `!mod rights revoke @role [right...]` | Owner or Administrator |
| Change what one member may do | `!mod rights limit <right> <count> <minutes>` | Owner |
| See who holds what and who is suspended | `!mod rights status` | Staff |
| Lift a suspension and start the count again | `!mod rights clear @member` | Owner |

Each right covers its action and its reversal: `ban` also unbans, `timeout` removes a timeout, `lock` unlocks, `quarantine` releases and `jail` unjails. Warnings, deleting a single message, `!lockdown`, reads, cases and settings have no right and stay as they are. A member with a right passes the native check for that right's actions and nothing else, with two limits on how narrow that is: A timeout and a quarantine share one recovery type, so `timeout` can lift a quarantine and `quarantine` can lift a timeout, and a purge names no target, so `purge` can delete anyone's messages, including the owner's. They still need the staff role for the area, DEFCON still applies, the target must rank below them and NeonFlux, the owner, Administrators and NeonFlux are still protected, and NeonFlux still needs its own permission and rank. A member who holds the real permission acts natively and no right is involved. A member with a staff role and no right gets the same refusal as before. A right counts only through a role that ranks below NeonFlux, so a role moved above it stops counting, a channel action needs a member who can view the channel, and a member who is timed out holds no right until it ends. `!mod recover` keeps needing the real permission, so someone else checks an unconfirmed action

The backend decides each action in the transaction that reserves it, from the stored grants and the bot's fresh read of the member's roles. What the bot remembers only chooses what help shows and whether a purge goes on to its preview. The bot reads the member and target once more right before it acts, and the backend checks once more that rights are on, the grant stands and the member is not suspended, so turning rights off or revoking stops an action nothing was sent for yet. An action with an unknown outcome is counted once and never repeated

A member may use each right this many times in a sliding window, and all members together three times that:

| Right | Member limit | Server-wide ceiling |
| --- | --- | --- |
| `ban` | 3 in 10 minutes | 9 |
| `kick` | 5 in 10 minutes | 15 |
| `timeout` | 10 in 10 minutes | 30 |
| `purge` | 5 in 10 minutes | 15 |
| `slowmode` | 10 in 10 minutes | 30 |
| `lock` | 5 in 10 minutes | 15 |
| `quarantine` | 5 in 10 minutes | 15 |
| `jail` | 3 in 10 minutes | 9 |

A limit holds 1 to 50 actions in 1 to 1440 minutes. Going over a member's limit refuses the action, suspends that member's rights until `!mod rights clear` and sends a record to the security metadata log. Reaching the server-wide ceiling refuses and records too, without suspending, since other members' actions put it there. A purge counts as one action however many messages it deletes. An action the backend refuses for another reason costs nothing

Each action through a right feeds [anti-nuke](#anti-nuke), since its audit entry names NeonFlux and this is the only record of who asked. When anti-nuke fires on that member their rights are suspended, in dry-run as well, since a refused bot action hurts nothing. In enforce, its strip response also takes a role that holds a right, and `!antinuke restore` gives it back. Anti-nuke's trusted accounts only alert, so they are not suspended. NeonFlux stays exempt only for its own automation. The audit reason sent to Fluxer and the staff log name the real member

`!help` lists what a member can run through their rights. `!health safety` stops asking a staff role for a permission it holds as a right, and warns while rights are on with limits above the default. Rights stay out of backups, since a restore from an old archive or by a hacked owner must not hand out moderation rights, and the owner grants them again by hand. They are in the readable export

What this can do:

- A staff role with no real permission cannot act in Fluxer itself, so a hacked staff account can only do what the limits allow through NeonFlux, and every action has a case

What this cannot do:

- It cannot limit a hacked owner, who can turn it off, or a hacked Administrator, who has every real permission
- It cannot limit a member holding real permissions, who acts natively where the bot sees only audit entries
- It cannot stop a hacked staff account within its limits. Three bans still happen before the limit stops the fourth
- NeonFlux's own token becomes the higher value target, since it holds the permissions these roles no longer need. Its permissions cannot be narrower than what the granted rights use

### Anti-nuke

Anti-nuke watches the activity log for one account destroying the server faster than a person works. It starts off and on watch only, it needs View activity log, and only the server owner or an Administrator can use it. Turning it down, reading incidents and restoring roles stay reachable at DEFCON 1

| Task | Command |
| --- | --- |
| See it or turn it on and off | `!antinuke status`, `!antinuke module on\|off` |
| Choose whether it acts | `!antinuke mode dry-run\|enforce` |
| Set how much one account may do that fast | `!antinuke limit bans\|kicks\|channels\|roles <count> <seconds>`, 2 to 100 actions in 5 to 3600 seconds |
| Choose what enforce does | `!antinuke response strip\|kick\|ban`, strip by default |
| Let it start the lockdown | `!antinuke lockdown on\|off`, off by default |
| Accounts it only alerts about | `!antinuke trust add\|remove @member`, `!antinuke trust list [next]` |
| See what it found | `!antinuke incidents [next]`, `!antinuke incident <number>` |
| Give roles back | `!antinuke restore @member` |

The limits start at 10 bans, 10 kicks, 5 channels deleted and 5 roles deleted, each within 30 seconds. It also fires on two prunes within five minutes, 10 webhooks or 15 unbans within 30 seconds, 30 new channels or roles within 15 seconds, dangerous permissions added to 5 roles or a role with them given to or taken from 20 members within 30 seconds, whether Fluxer records that as a role update or as a member update with the roles among its changes, and destruction spread across kinds within 30 seconds. Accounts acting together fire when each reached 60% of a limit within half its window and they reach it between them, so two people tidying side by side do not. Slow burns only alert, and touch nothing, since ordinary maintenance reaches the same pace: Four times the bans or kicks limit in an hour, kept up for at least 20 minutes, and 2.4 times the channels or roles limit in half an hour, at most one alert per account each half hour. So a slow burn by a person is reported, not stopped. A bot working faster than one action per 15 seconds at that count is stopped, for bans and kicks as for channels and roles, and a slower one, such as a spam filter or a voice bot closing rooms, is left alone. The numbers come from labeled cases, as [the contributing guide](CONTRIBUTING.md#detector-evals) describes, and no real server's history has tested them yet, so start in dry-run

It cannot stop the owner or anyone ranked at or above NeonFlux, and it never acts on NeonFlux or a trusted account. Those only raise an alert, so keep NeonFlux's role above every role that holds dangerous permissions. The owner and trusted accounts are nobody's partner either, so working beside them never counts against a moderator. `!health safety` names the roles it cannot reach while it is on. NeonFlux's own actions never count. Its moderation commands report what the member did, for bans, kicks and unbans and for everything a [bot-only right](#bot-only-staff-rights) does, since their audit entries name NeonFlux

In enforce, one incident acts once. NeonFlux claims the incident with the backend first, reads the account fresh and makes one native call, and an incident for the same account within five minutes does nothing more. When that call is known to have failed, the staff log says so at once and the account's next action counts again, for up to five tries within those five minutes. Strip removes every role carrying a dangerous permission that NeonFlux outranks and stores exactly what it removed, and a bot with no such role is kicked. A call Fluxer refused, or one NeonFlux lacks the permission for, fails. One whose outcome is unknown stays uncertain and is never repeated, and `!antinuke incident <number>` reads the exact member and settles it. `!antinuke restore @member` reads the member and gives back only what its newest such incident removed and the member lacks, and forgets the account's count so its next action starts from nothing. A jailed member is refused until the release, since the jail would take the roles away again while the incident counted as settled. A strip that failed holds nothing to give back, so a later demotion by staff cannot be undone. A role that now ranks at or above NeonFlux stays out, the reply names it and the incident can be restored again. A deleted role is named as gone. The account is not told by DM. An incident is recorded in the server's newest 200 with what was observed, what was done and how it ended, shown by `!antinuke incidents` to the owner and Administrators, and under Private cases on the website to the owner and the private data role, even while logs are off. Each adds an `anti-nuke-incident` record to the metadata log's `security` category and a note in the staff log channel. Metadata logs start off, so `!setup antinuke` says it needs a step until one of them can reach staff. In dry-run, called watch only in every reply, it records and alerts only

The lockdown starts only when stopping one account cannot contain it: Two accounts fired within five minutes, or an account ranked at or above NeonFlux fired. It needs `!antinuke lockdown on` and enforce, and otherwise the incident says it was not allowed. Lift it with `!lockdown off`

The settings stay in memory, loaded once when a server starts, and the counts stay in memory only, at most 400 actions for each of 200 accounts per server. An audit entry costs no backend call while it is off and while nothing fires, and a restart forgets the counts. Only a dangerous role given or taken counts as a member role change, so role bots do not add up. Each entry counts at its own time, from its ID, so entries a lost connection held back and delivers at once do not look like a burst. A read that fails during an incident, such as a 429, leaves an incident that only alerts, and the account's next action can still be acted on. A live test showed real audit entries firing the channels, roles, creates, grants, webhooks, kicks, bans and unbans rules, and NeonFlux's own actions firing nothing. Stripping a real member and the exact restore ran from simulated audit entries. Kicking or banning a real member, starting a lockdown from an incident and the prune audit entry, action 21, remain unproven

### DEFCON

| Level | Behavior                                                             |
| ----- | -------------------------------------------------------------------- |
| 3     | Normal operation                                                     |
| 2     | Staff commands and private appeals only. Public commands are blocked |
| 1     | Only critical owner or Administrator controls                        |

Use `!defcon status`, `!defcon diagnose` and `!defcon set 1|2|3`. Critical controls include status, diagnosis, DEFCON
changes, disabling protections or setting them to watch only, `!lock`, `!lockdown on`, recovery checks, the recovery inbox, presets (applying one is still refused at DEFCON
1), unlock, release, untimeout and unban. Join bursts can raise the level to 2 when `raid-mode defcon2` is set,
never to 1. DEFCON limits who can use NeonFlux and locks no channel, which its replies and help say with a pointer to
`!lockdown on`, the [server-wide lockdown](#server-wide-lockdown). At level 1 staff who send a command the level stops get one line
that names it and `!defcon set 3`, and members get no answer. In single mode the bot shows the level in its presence and
restores it at startup

At level 3 every command passes the DEFCON check, so the bot reads the sender's roles and permissions for that check only while the last answer from the backend reported level 1 or 2, or when the check refuses a command the bot expected at level 3. Commands still read the sender fresh before they act. The check for each member message travels with its message protection while automod or honeypots are on, and the check for a join travels with join protection while it is on

### Appeals

Members send their `!appeal` commands in a one-to-one DM with the bot. Server membership is not required, so banned users can appeal when Fluxer delivers the DM. `!appeal cases` and `!appeal list` page with `next`

```text
!appeal cases
!appeal submit 12 Please review this case
!appeal list
!appeal show 3
!appeal withdraw 3
```

Members see only their own cases and appeals. Each case accepts one open appeal per user and 20 appeals per user in all, since closed and withdrawn appeals are kept and submitting and withdrawing again and again would otherwise store appeals without end. Staff use `!appeal review [next]`, `!appeal review open [next]`, `!appeal review <appeal>` and `!appeal approve|reject <appeal> <reason>` in a server channel or a DM with the bot. Details and decisions are sent privately. The list shows every appeal with its status, newest first, and `review open` lists only the appeals still waiting for a decision, oldest first, so a decided appeal leaves it and new ones join its end. Owners and Administrators use `!appeal module on|off`, and `!appeal status` shows whether appeals are on, how many wait for review and who reviews them. Approving an appeal does not reverse the sanction, so staff reverse it separately. The approval card names the one command that does, with the member and the case number

A new appeal posts a note with the member, the case and the command to read it in the staff log channel, unless a metadata log takes appeals. The note leaves the appeal's text out. A decision, in chat or on the website, sends the member one DM with the result and the reason. It is saved first, so closed DMs of the member or the reviewer never undo it, and the reply says which DM did not arrive

Nobody but the server owner may void or reword a case about themselves or decide their own appeal, also not an Administrator

### Live moderation check

`pnpm smoke:live` from `projects/` is an opt-in script that checks moderation against a real development server through REST, without a gateway connection. Copy [the example](../projects/bot/smoke-live.example.json) to the ignored `projects/bot/smoke-live.local.json` and fill in a server that the backend in `projects/bot/.env` serves, an owner or Administrator as operator, a willing member below the operator and bot as target, and a channel

Stop the gateway bot first. The script warns the target, quarantines them for 30 seconds, locks the channel and checks the DEFCON gates, then reverses each change and restores the original settings, also after a failure or Ctrl+C. It prints each check and exits with code 1 when one fails. Cases and notices remain as normal history. Its command sources are synthetic, so a pass does not prove gateway command dispatch, member DMs, visible presence or restart behavior

## Publishing and scheduled publishing

### Drafts, templates and posts

Server owners and Administrators prepare drafts and reusable templates with `!publish`

```text
!publish create announcement
!publish set announcement content "Release notes"
!publish set announcement title "New release"
!publish set announcement color #3d66b8
!publish field announcement add "Status" "Available" on
!publish preview announcement
!publish send announcement #announcements
```

The send reply gives a post number. To change the sent message, update the draft and run `!publish edit <post-number> announcement`. The bot first checks that the message still matches what it last sent

| Task                                 | Command                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Create, show, delete or preview      | `!publish create\|show\|delete\|preview <name>`, `!publish list [next]`                                                     |
| Copy a draft                         | `!publish clone <name> <new-name>`                                                                                          |
| Work with templates                  | Put `template` after `!publish`, for example `!publish template create welcome`                                             |
| Copy a template into a draft         | `!publish template clone <name> <new-name> draft`                                                                           |
| Set text                             | `!publish set <name> content\|title\|description <text>`, without quotes and with its line breaks, `url "URL"`, `timestamp 2026-01-31T18:00:00Z` or `color #RRGGBB` |
| Set author and footer                | `!publish set <name> author "name" ["URL"\|none] ["icon URL"\|none]`, `footer "text" ["icon URL"]`                          |
| Set media                            | `!publish set <name> image\|thumbnail "URL" ["description"]`                                                                |
| Manage fields                        | `!publish field <name> add "name" "value" [on\|off]`, `set <1-25> ...`, `remove <1-25>`                                     |
| Clear parts                          | `!publish clear <name> content\|embed\|title\|description\|url\|color\|timestamp\|author\|footer\|image\|thumbnail\|fields` |
| Inspect posts                        | `!publish posts [next]`, `!publish status <post-number>`                                                                    |
| Check a post with an unknown outcome | `!publish reconcile <post-number>`                                                                                          |
| Record a post's outcome by hand      | `!publish resolve <post-number> sent <message-id>`, `!publish resolve <post-number> failed`                                 |
| Stop tracking a post                 | `!publish forget <post-number>`                                                                                             |

A message has up to 2000 code units of content and one embed with up to 25 fields and 6000 code units of embed text. URLs must use HTTP or HTTPS and fit in 2048 code units. The bot does not fetch media or upload files

When a send or edit has an unknown outcome, `reconcile` reads the known message, or staff use `resolve` to record what happened. Edit and forget work again once the outcome is known. Deleting a draft or forgetting a post never deletes the message. Attempt history is kept for 180 days. Publishing has no switch: A draft or role panel is posted only when staff send it. `!publish module on` and `off`, which older servers needed, answer that they are no longer needed and change nothing. DEFCON 2 still allows Administrators to publish, and DEFCON 1 allows only status, the post list and reconcile

### Scheduled publishing

Owners and Administrators plan one-off or repeating announcements with `!publish schedule`. Schedules and the scheduling module start disabled. A schedule copies the draft or template as it is when the schedule is created or its content is replaced, so later edits to the source do not change it

```text
!publish schedule create news draft notice #announcements 2030-06-03T18:00 Europe/Berlin weekly 1 3
!publish schedule module on
!publish schedule enable news
!publish schedule status news
```

| Task | Command |
| --- | --- |
| Create | `!publish schedule create <name> draft\|template <source-name> #channel YYYY-MM-DDTHH:mm IANA/Zone [reject\|earlier\|later] [daily\|weekly <interval> [<count>\|until YYYY-MM-DD\|ongoing]]` |
| Show or list | `!publish schedule show <name>`, `list [next]` |
| See the upcoming dates or the post | `!publish schedule dates <name> [next]`, `!publish schedule preview <name>` |
| Inspect settings or deliveries | `!publish schedule status [<name> [next]]` |
| Replace content | `!publish schedule update <name> content draft\|template <source-name>` |
| Replace time | `!publish schedule update <name> time YYYY-MM-DDTHH:mm IANA/Zone [reject\|earlier\|later] [daily\|weekly <interval> [<count>\|until YYYY-MM-DD\|ongoing]]` |
| Change destination | `!publish schedule update <name> destination #channel` |
| Enable, pause or cancel | `!publish schedule enable\|disable\|cancel <name>` |
| Check a known post | `!publish schedule reconcile <name> <post-number>` |
| Forget settled deliveries | `!publish schedule forget <name> [date-number ...] [confirm]` |
| Turn the module on or off | `!publish schedule module on\|off` |

Each schedule has a unique name. The first date must be in the future and may be any time ahead. A repeat ends after a number of dates, on a date (that day's post included) or never, which is the default when no end is given. A first date whose local time does not exist is rejected, and a repeated one needs `earlier` or `later`. Without a word after the zone, `reject` applies

A repeat stores up to its next 26 dates within 180 days, counted from the first date while that is further ahead, and adds the next one as each comes due. `!publish schedule show` shows the next date, and the dates list shows the stored upcoming dates. A later date whose local time does not exist, or repeats while the schedule uses `reject`, is skipped, never guessed, and `!publish schedule show` names it. A schedule counts toward the limit of 50 while it is not cancelled and has a date left to post

Enabling never catches up on missed dates. A delivery that comes due while the bot is down still sends until local midnight after its due time. Cancel closes remaining dates permanently. Scheduled posts are sent as the bot and need the bot's channel permissions, the scheduling module and DEFCON 3. A post that comes due at DEFCON 1 or 2 waits without requests and sends once DEFCON is set to 3, until local midnight after its due time. A post that comes due while its schedule or the scheduling module is off also waits without requests, and is skipped at local midnight or, if the switch was turned back on first, as before that activation, because enabling never catches up on missed dates. Forgetting removes tracking without deleting messages. Settled history is kept for 180 days. An update removes the future dates it replaces that never started sending, and a content or channel update keeps the same times

## Role panels, reaction verification, autorole and reservations

Reaction panels, rules verification, autorole and the role picker each start disabled. The owner or an Administrator configures them. The bot needs Manage roles and a role above every role it assigns. It only assigns roles with ordinary permissions, never everyone, roles managed by Fluxer, privileged roles or staff roles, and it does not create roles

The bot adds and removes a member's roles one at a time, handles up to four members at once and keeps unrelated roles. A panel maps up to 20 emojis. On a panel with any number of roles a member's reaction makes NeonFlux read that emoji's reactions only, and on one with a single choice every mapped emoji's. Fluxer allows 30 such reads per channel every 10 seconds, which NeonFlux waits for in a rush, and 30 different reactions on a message. It removes a role only if it added it during the member's current stay and no other panel, verification or autorole still needs it

### Reaction role panels

One command creates a panel, posts it and turns reaction roles on

```text
!roles post #roles exclusive "Pick a color" 🔵 @Blue 🟢 @Green
```

`exclusive` allows one choice, and without it members pick any number of roles. The posted message holds the text and a line for each emoji and role, unless the text already names every role. The text may go without quotes, since the emojis and roles are read from the end. The panel takes its name from the text, such as `pick-a-color`, with a number when that name is taken, and the reply shows the name and the commands that change the panel. The text is also saved as a draft, so `!publish set <draft> content "text"` and `!publish edit <post-number> <draft>` change the posted text, which does not follow later changes of the roles

NeonFlux checks the roles, the channel and its Add reactions permission there before it saves anything. When the message still could not be posted, the panel stays saved without a post, and the same command posts it. Reaction roles and the panel turn on once the post is confirmed

A panel can also be built step by step, for example to post it with an embed. Compose the message with `!publish`, then publish it through `!roles` so the bot tracks that exact message

```text
!publish create colors
!publish set colors content "Choose your color"
!roles create colors exclusive
!roles map colors 🔵 @Blue
!roles map colors 🟢 @Green
!roles publish colors #roles colors
!roles on
```

Toggle panels allow any combination, and exclusive panels allow one choice, where a new reaction takes the place of the one before it and NeonFlux takes the old one off when it has Manage messages. Each emoji and each role appears once on a panel, so a role moves to another emoji once its old emoji is unmapped. A posted panel keeps at least one role, so to move its only role to another emoji, change the emoji on the dashboard. Members react or use `!roles choose colors 🔵`, or `!roles choose colors none` to clear. A posted panel changes under its posted message. Mapping and unmapping emojis, required and excluded roles, turning it on or off and a switch to toggle apply at once, and reactions whose role is unchanged keep counting. NeonFlux clears the reactions of an emoji whose role changed and adds its own reaction for each emoji, and a cleared emoji counts again once NeonFlux reported it, so a reaction left under the old meaning never gives the new role. Members react again for the new role. A role the panel no longer gives is taken back at the member's next reaction check, when NeonFlux gave it through the panel and nothing else needs it. A switch to exclusive waits for a new panel message, because members may hold several of the panel's roles. The posted message works under its old settings until then, also when other changes wait beside the switch

A reaction the backend refuses, because the member lacks a required role, has not accepted the rules or NeonFlux may not give the role, is taken back, and a note in the panel's channel says why for 15 seconds, at most five notes at once per server. When very many members pick at the same time and Fluxer's limit holds a pick back for too long, the note asks them to react again in a minute. A role change Fluxer refuses counts as failed, so the member can ask for the role again once staff fixed the cause. Only a change without a clear answer stays unconfirmed

When someone clears the reactions of a posted panel or of one of its emojis, NeonFlux adds its own again, at most once in 30 seconds per message, and every member keeps their roles. After a start or a lost connection it looks at the reactions on posted panels and the rules message, one page a second and up to 60 pages, and handles whoever reacted meanwhile, lacks the role and never got it from the panel. It leaves out emojis with more than 500 people, and on the rules message members who joined more than a day ago

`!roles publish` on a posted panel posts a fresh message, and the earlier message stops giving roles. This also brings back a panel whose message was deleted. The text of the posted message can be changed with `!publish edit <post-number> <draft>`, and `!roles show` shows the post number and any emojis whose reactions are still to update. When NeonFlux could not clear them, it tries again at the next reaction on the panel, which also removes a reaction on such an emoji, and `!roles reactions <name>` finishes the update at once. That check reads the members the panel already gave a role

Reactions on messages that are not role or verification panels or suggestion cards usually cost no Fluxer or backend requests

| Task | Command |
| --- | --- |
| Show or list panels | `!roles show <name>`, `!roles list [next]` |
| Require or exclude roles | `!roles requires\|excludes <name> <emoji> @roles...\|none` |
| Change a mapping or mode | `!roles unmap <name> <emoji>`, `!roles mode <name> toggle\|exclusive` |
| Enable, disable or delete | `!roles enable\|disable\|delete <name>` |
| Retire a published panel | `!roles retire <name>`, then `!roles next <name>` if it stopped |
| Inspect history | `!roles history <name> [next]` |
| Recheck or finish updating a panel's reactions | `!roles reactions <name>`, `!roles jobs`, `!roles resume <name>` |
| Check or withdraw a member's roles | `!roles reconcile <name> [@user] [next]`, `!roles withdraw <name> [@user]` |
| Status and module | `!roles status`, `!roles on\|off`, `!roles help` |

`!roles history` and `!autorole history` list the kept role changes, the newest first, with the member, the role and what became of it

Retire and delete withdraw the roles a panel granted, within the same command, and go on by themselves until none is left. Delete then removes the posted message as well, and the answer of retire links the message, which stays. That covers every revision of the panel,
because posting a fresh message leaves the grants of the earlier message behind. A reaction on the current message takes
none of those away, unless the panel allows one choice. Reacting for the role there and taking that off, or `!roles choose`, does. The panel stops taking choices as soon as its first revision starts to withdraw. If a role
change has an unknown outcome, `!roles reconcile` checks that member once the attempt window closes, also when the member rejoined since, and
`!roles next <name>` runs the panel's withdrawal again through every revision, so it continues from the revision that
stopped, and a stopped deletion is finished by sending `!roles delete <name>` again. `!roles jobs` counts the reaction
checks that run, wait or stopped and names the stopped panels. Withdraw and reconcile are Administrator recovery
commands. Withdrawing one member's roles also takes their reactions off the panel, so a later look at missed reactions does not give the roles back. Reconcile also settles an unconfirmed change of someone who left. Settled role history is kept for 180 days, and the role records and accepted rules of someone who left are deleted 30 days later, unless they came back

### Rules verification

```text
!verify set #rules @Member ✅ "Read the rules and react"
```

The command sets the access role and the reaction, posts the message and turns rules verification on. Sent again with the same channel, role and emoji, it changes the text of the posted message, and everyone stays verified. Another channel, role or emoji takes a new message, so the command first says that every member would accept again, and the same command with `confirm` right after `set` posts the new panel. `confirm` at the end works too. The earlier message then no longer counts

The same can be done step by step, for example to post the rules with an embed

```text
!publish create rules
!publish set rules content "Read and accept the current server rules"
!verify configure @Member ✅
!verify publish #rules rules
!verify on
```

A member reacts to the rules panel, and the bot sends a private link to the [web check](WEB.md#verification), where
the member keeps a spark inside a wandering whirl of dots that shows only in motion. `!verify` sends a new link. Chat verification uses the server's verification panel whatever
its name, and `!verify configure` creates it as `rules` and explains a name clash. Without a website address, posting the rules and turning verification on are refused.
`!verify cloudflare on` or the dashboard asks Cloudflare Turnstile too, which is recommended, starts off and is refused without the host's keys. `!verify kick on`, `!verify kick <time>` in whole hours up to 30 days, or the dashboard kicks members who join from then on and do not verify within that time, 24 hours unless another is set. NeonFlux sends them a direct message with the reason first, and kicks them also when that cannot be delivered. It asks Fluxer for the member, the rules message, the access role and its own right to kick right before, and leaves the member in when one of them fails. Members who joined while the bot was away get their whole time from its start, looked up among the 100 newest. `!verify` always answers in the channel with the next
step, including when the link could not be sent to the member's direct messages, when the rules panel must be published
again and when the member is already verified. A reaction on the rules message that brings no link shows the same sentence under the message for 15 seconds.
Reactions on the rules message have a line of their own in each server, so members who pick roles never hold them up. When NeonFlux cannot give the access role any more, or the server's 500 links of an hour are used up, it posts one note where it posts its note on joining, and another only after a member got in again or after a restart.
`!verify status` shows whether the acknowledgement was saved and the role granted, and `!roles status` also shows whether Cloudflare is asked, where the host has the keys. Administrators use
`!verify review <reference>` with the reference from the member's link message to help a member who cannot complete the
web challenge, or mark them as verified in the [member list on the dashboard](WEB.md#verification). The owner, Administrators and members whom staff gave the access role count as verified without either. NeonFlux gives the owner and Administrators the access role itself, when verification is turned on, when it starts and when someone gains an administrator role, so Fluxer shows them as verified too. There are also `!verify reconcile [@user] [next]`, `withdraw [@user]`, `retire` and `next` for recovery. A review that fails
says why, such as an unknown reference or a request that is already complete

A rules panel that has a role or a published message holds back member features such as role grants, temporary roles, events and birthday and anniversary consent until a member accepts the rules, even while verification is off. Until members can accept it, with verification on and the current rules panel published and turned on, the dashboard overview, `!setup` and `!recovery` show rules verification as on but needing a step, and `!health` checks its permissions

### Role picker

Members claim and drop roles on the [website](WEB.md#role-picker) from menus that the owner or an Administrator sets up in chat or in the dashboard. The role picker starts off

```text
!rolepicker menu add colors single "Pick one colour"
!rolepicker menu role add colors @Red @Blue
!rolepicker on
```

| Task                            | Command                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open it, as a member            | `!rolepicker`, which answers with the link to the menus                                                                                                       |
| Status, switch and help         | `!rolepicker`, `!rolepicker on\|off`, `!rolepicker help`                                                                                                      |
| List, show, add or remove menus | `!rolepicker menu list`, `!rolepicker menu show <name> [next]`, `!rolepicker menu add <name> single\|multi ["description"]`, `!rolepicker menu remove <name>` |
| Change a menu                   | `!rolepicker menu set <name> mode single\|multi`, `!rolepicker menu set <name> description "text"\|none`                                                      |
| Menu roles                      | `!rolepicker menu role add\|remove <name> @roles...`                                                                                                          |
| Who may use it                  | `!rolepicker access`, `!rolepicker access allowed\|blocked [next]`, `!rolepicker access allow\|block\|unallow\|unblock role\|user <mentions or IDs>`          |
| Unconfirmed role change         | `!rolepicker reconcile @user`                                                                                                                                 |

A server has up to 100 menus, which hold up to 1,000 roles together, and a role belongs to one menu. One menu may hold all of them. These bounds keep the role picker within one backend record and one backup segment. A menu made on the website can have a name in any script for members, which `!rolepicker menu show` lists beside the short name that commands take. `!rolepicker menu list` shows 20 menus a page, and `!rolepicker menu list next` the following one. Menu roles follow the reaction panel rules: Below the bot's top role and the sender's, not everyone, not a staff role and only ordinary member permissions. A block always wins over an allow, and with no allowed roles or users every member who is not blocked may use the role picker. Like other role commands, turning the role picker off and removing a menu still work at DEFCON 1. Removing a menu keeps the roles members already chose

The work dispatcher wakes the server's dashboard worker when website requests are queued, so the bot handles them right away and an idle server makes no role picker requests. It takes a member's requests one after another, with one read of the server for all of them, and up to four members at once. It reads the member fresh, the backend checks the menus, the access lists, verification and the role rules, and the role change uses the same one-time claim as reaction panels. Picks on the website and reactions on role panels are one choice made in two places, so the same role may sit in a menu and on a panel, and the latest choice counts. In a single-choice menu a claim first drops the member's other role of that menu, which works only when the member picked that role and no other feature still needs it. A drop never removes a role that staff or another feature gave. The bot takes the member's reaction off the panels in chat when a role goes on the website, which needs Manage messages. A menu role the bot does not find in the server any more leaves the member page, and asking for it says that it was deleted. A role that is already in another menu is refused with the names of both, and an access list whose allowed roles were all deleted shows that nobody can use the role picker

A role change NeonFlux could not confirm blocks that member's next choice of the role.
After its few-minute window has passed, an administrator sends `!rolepicker reconcile @user`.
It reads the member again and records whether the role is there, without repeating the change, and the member can then
choose again.
It records one role change per command and says when another is left, so send it again for that one

### Autorole and reservations

Use `!autorole add|remove @roles...`, `!autorole list` and `!autorole on|off`. Autorole applies to future joins only and to humans by default. It gives any of the server's roles, up to the 250 Fluxer allows. A listed role that was deleted, or that NeonFlux may not give any more, is tried last, so members still get the others, and the same goes for a panel's choices. A deleted role in the list never keeps it from being changed. NeonFlux gives a join's autoroles, and the ones a rules verification unlocks, beside its handling of the server's events, so joins, commands and reactions about other members never wait for them. It gives them in rounds of five, and the member's own reactions, `!roles choose`, `!verify` and `!onboarding`, and a staff `reconcile` of that member, run between two rounds, so they wait for at most five of those roles. A command that has to wait says so at once and replies when it is done. Retiring or deleting a panel or the autorole list, and `next`, answer at once too and take back each member's roles in the background, after the server's earlier role work, such as autorole passes, is done. Autorole passes, `withdraw`, retiring, deleting, `next` and `!temprole reconcile` run one at a time per server in the order they came. NeonFlux adds one role per request, and Fluxer allows 20 of them per server every 10 seconds, so a long list takes a while and goes on as soon as Fluxer allows more. A restart forgets the roles that were not given yet, and `!autorole catchup` gives them. `!autorole humans off` includes bots. When verification is configured, autorole waits for it

A new member whom DEFCON, a timeout, a quarantine or a jail holds back goes on a waiting list, and gets the autoroles once nothing holds them back any more. `!autorole catchup` puts every member who lacks one of the roles on the same list, answers with how many there are and gives them one role a second, less than Fluxer allows, so joins and reactions go on beside it. The list is kept in the backend, so a restart continues it. `!autorole catchup` or `catchup status` shows how many are left, and `catchup stop` empties the list

A reservation gives an exact user ID extra roles when that user joins or rejoins, even before they are a member. Use `!autorole reserve <user-id> @roles...`, `!autorole unreserve <user-id>` and `!autorole reservations [next]`, which counts them and lists 10 at a time, or the dashboard. Up to 200 users can have one to 20 reserved roles, which keeps a change with the whole list inside one bot request. Saving does not grant roles to current members, and removing a reservation does not take roles away. Recovery uses `!autorole retire` once the list and reservations are empty, which withdraws every earlier revision of the list that granted roles first, `next`, `history [next]`, `reconcile @user [next]` and `withdraw @user`. `withdraw` answers at once and takes back every autorole role of the member in the background, with a note when Fluxer's role limit holds back the rest. When it is done it replies with the roles it removed and the claims it released, and counts apart the roles that were already gone, the ones another feature still gives and the ones NeonFlux did not confirm it gave, which it never removes. It stops at a role whose last change is not confirmed and names `reconcile`. A restart stops a withdrawal that has not finished, and sending `withdraw` again continues it

### Temporary roles

Staff give a member a role for a set time, and NeonFlux removes it when the time ends. Giving, renewing, shortening, ending and listing need Manage roles, or the server owner or an Administrator, and giving or ending a role also needs a highest role above it. The role follows the rules of every role NeonFlux assigns: Below the NeonFlux role, not the everyone role, not a staff role and only ordinary member permissions. Like other role grants, a member who is timed out, quarantined or has not accepted configured rules verification cannot receive one

```text
!temprole add @member @Winner 7d
!temprole set @member @Winner 3d
!temprole remove @member @Winner
```

| Task                                              | Command                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Give a role for a set time                        | `!temprole add @member @role [duration]`                                                                        |
| Renew or shorten a grant, counted from now        | `!temprole set @member @role <duration>`                                                                        |
| End a grant early and remove the role             | `!temprole remove @member @role`                                                                                |
| List grants, the earliest end first               | `!temprole list [@member] [next]`                                                                               |
| Show or change role defaults, ten roles to a page | `!temprole defaults [next]`, `!temprole default @role <duration>\|none`, `!temprole max @role <duration>\|none` |
| Recover after an unconfirmed role change          | `!temprole reconcile @member`                                                                                   |

Durations are written like other durations, in any case, such as 30m, 12h, 7d, 2w or 1d12h, from 1 minute to 100 years, which keeps every end a calendar date. Without a duration, `add` uses the role's default duration, and a role's longest duration limits `add` and `set`. Defaults need Manage community and can also be set in [the dashboard](WEB.md#temporary-roles). A member holds one grant per role, so up to all of the server's roles, and up to 1,000 roles, as many as NeonFlux reads of a server, have defaults. `!temprole list @member` shows a member's grants ten to a page

NeonFlux removes only roles it adds, so a role the member already holds cannot become temporary. When the time ends, the bot reads the member and the server's roles fresh and removes the role through the same role ownership as panels and autorole:

- A role that staff already removed is left alone, and the grant ends
- A role another NeonFlux feature, such as a reaction panel or autorole, still gives stays, and the grant ends
- A member who leaves loses the role with the membership, and the grant waits until its end time. A member who rejoins before then gets the role back once join protection lets the join through, after the usual checks of DEFCON, timeout, quarantine, rules acceptance and the role's rank, with new role ownership for the new membership. The join moves the grants and NeonFlux gives the roles back right after, beside event handling, so a member's grants and autoroles never hold up the joins after them. A role the member already holds on rejoining is left alone. `!temprole remove @member @role` ends a waiting grant
- A member who cannot receive the role yet, because they still need to accept the rules or a timeout, quarantine or the DEFCON level blocks it, waits. `!temprole list` and the dashboard say so, and NeonFlux tries again every 10 minutes until the end time and at once when the member accepts the rules. A rejoin moves the grants also while DEFCON is raised, so the role comes back after it. The recovery inbox leaves these grants out, since they need no staff step
- A rejoin while the bot is offline moves the grant only when the member accepts the rules or staff run `!temprole reconcile @member`. Otherwise the grant ends at its end time
- A deleted role ends the grant
- Fluxer adds or removes 20 roles per server every 10 seconds. When its limit holds back the role change of a running, rejoined or ended grant, NeonFlux tries again as soon as the limit allows, without showing a problem. `!temprole add` that cannot give the role, for this or any other reason except an unconfirmed change, keeps no grant and says so, so send it again
- When NeonFlux lacks Manage roles or ranks at or below the role, the grant stays with the problem shown in `!temprole list` and the dashboard, and NeonFlux tries again every 10 minutes once the grant has ended. A problem recorded before the end time shows as needing attention in `!temprole list` and waits for the end time as well. `!health` names the fix
- An end time that passes while the bot is offline is handled soon after the bot starts again

If Fluxer does not confirm a role change, NeonFlux never repeats it. The grant shows the problem until the server owner or an Administrator runs `!temprole reconcile @member`, which reads the member's roles, records what Fluxer shows and settles the member's grants. For a member who left, it settles the unconfirmed change and their grants without a role read. It answers at once and settles the grants in the background, so later commands never wait for it, and it replies with the result when it is done. A restart stops a check that has not finished, so send it again. Giving and renewing need DEFCON 3. Ending, listing and recovery also work at DEFCON 1 and 2 for the server owner and Administrators

Each role change is kept in the role history for 180 days like other managed role changes, and the Fluxer audit log shows `Temporary role` or `Temporary role ended` as its reason. A renewal changes only the end time, so it adds no role history entry

### Newcomer checklist

A checklist of up to five steps guides new members through features the server already uses. New members see it with their welcome or DM greeting, and anyone checks what is left with `!onboarding`. The checklist starts off. The server owner or an Administrator sets it up in chat or in [the dashboard](WEB.md#newcomer-checklist)

```text
!onboarding add rules
!onboarding add panel colors
!onboarding add menu languages
!onboarding add link #introductions "Say hello and tell us what you play"
!onboarding role @Settled
!onboarding on
```

| Task                                             | Command                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Show the member's own checklist and what is left | `!onboarding`                                                                              |
| Show the checklist as configured                 | `!onboarding status`                                                                       |
| Add a step at the end                            | `!onboarding add rules`, `add panel <name>`, `add menu <name>`, `add link #channel "line"` |
| Remove a step                                    | `!onboarding remove <position>`                                                            |
| Choose the greeting that carries it              | `!onboarding delivery welcome\|dm`                                                         |
| Set or clear the completion role                 | `!onboarding role @role\|none`                                                             |
| Turn it on or off                                | `!onboarding on\|off`                                                                      |
| Check an unconfirmed completion role             | `!onboarding reconcile @user`                                                              |

Members finish each step through the feature it names, and NeonFlux follows what those features already record:

- `rules`: Accept the current rules through [rules verification](#rules-verification), including the web check
- `panel <name>`: Hold a role from that published [reaction role panel](#reaction-role-panels)
- `menu <name>`: Hold a role from that [role picker](#role-picker) menu. The step links to the menus on the website
- `link #channel "line"`: A channel to visit with a line of up to 100 characters. It needs no finishing

A step whose panel, menu or rules verification is not published or turned off is left out until it is back. A greeting sent after verification leaves out the rules step, since the member has just accepted them. A link step whose channel was deleted is left out for good, once the bot sees the deletion or staff send `!onboarding status`, which names it. The checklist goes at the end of the greeting of the chosen route, so that route must be configured and on, see [welcome and goodbye](#welcome-and-goodbye). While it is off, `!onboarding on`, `status` and `delivery` say so, and `!setup` shows the checklist as needing a step. The greeting copies the checklist when the member joins

NeonFlux checks a member's progress when their roles change, while it holds a role of every step, and when they send `!onboarding`. It keeps the checklist and the roles that finish each step in memory and reads them again after its own changes and every ten minutes, so ordinary role changes cost no backend request. A member finishes the checklist once per membership. A finished member is counted for [server analytics](#server-analytics), as a number only, and receives the completion role when one is set. The completion role follows the rules of every role NeonFlux assigns, and a member who is timed out, quarantined or has not accepted configured rules cannot receive it. If Fluxer refuses the role, `!onboarding` tries again. If Fluxer does not confirm it, NeonFlux never repeats it, and an Administrator settles it with `!onboarding reconcile @user`. NeonFlux does not remove the completion role, also not when it is changed or cleared later

At DEFCON 1 only turning the checklist off and `!onboarding status` work, for the owner and Administrators. Members use `!onboarding` like other member commands, so DEFCON 2 blocks it for them

## Welcome and goodbye

Owners and Administrators configure three routes: a channel welcome, a private DM greeting and a channel goodbye. All start off and apply to human members. One command saves a route's text, picks its channel and turns it on

```text
!welcome set #welcome Hi {user.mention}, welcome to {server.name}
!welcome dm set Hi {user.name}, thanks for joining {server.name}
!goodbye set #departures {user.name} left {server.name}
!welcome preview
```

The text runs to the end of the command and keeps its line breaks. The same command changes the text or the channel later and keeps the route's timing. The text is saved as a [publishing template](#drafts-templates-and-posts) named `welcome`, `welcome-dm` or `goodbye`. `set` changes that template only while the route follows it, it holds text alone and no other greeting follows it. Any other template stays as it is, and the text takes the next free name, such as `welcome-2`

A template written with `!publish` can hold an embed, and `configure` chooses it with its timing. A route follows its template by name, so an edit to the template reaches the next greeting right away. When the template is deleted or an edit makes it invalid for the route, such as a placeholder the route cannot fill, the route sends the copy saved when it was last configured. A greeting that waits for rules verification keeps the text rendered when the member joined

```text
!welcome configure arrival #welcome join
!welcome dm configure private_arrival verified
!goodbye configure departure #departures
!welcome on
!welcome dm on
!goodbye on
!welcome preview
```

Each of `!welcome`, `!welcome dm` and `!goodbye` supports `set`, `configure`, `on|off`, `clear`, `preview`, `show`, `status [delivery-number]`, `history [next]`, `member @user` and `help`. `!welcome rate <1-60>` sets the shared sending pace per minute, default 10, where after a quiet time the first five go out at once, and `!welcome retention <30-3650>` sets how many days delivery history is kept, default 30

- Placeholders are `{user.name}`, `{user.mention}`, `{user.id}`, `{server.name}`, `{server.id}` and `{channel.id}`. `{user.mention}` can notify only the greeted member, and `{channel.id}` works only in channel routes. `!welcome mentions on` and `!goodbye mentions on` let the members and roles the text mentions by itself be notified too. That starts off, never covers everyone, and a member's name is escaped, so it cannot add a mention. Fluxer notifies only for mentions in the message text, so a channel greeting whose `{user.mention}` appears only in its embed also starts its text with the mention, unless the text is too long to take it
- Filled-in placeholders can make a greeting longer than its template. When the message text would pass 2,000 characters, or the embed would pass one of Fluxer's embed limits, every text in that part that grew is cut back to its length in the template, so a valid template always goes out
- A member who joins while the backend does not answer gets the greeting, autoroles and running temporary roles once it does, for up to 15 minutes after the join
- Welcome and DM routes need `join` or `verified` timing. `verified` waits until the member completed rules verification and holds the access role. While nobody can accept the rules, the reply and the dashboard say that nobody gets such a greeting
- Enabling a route does not greet existing members, and the bot greets a join only when it sees the join within 15 minutes
- Goodbye is sent when a member leaves, including members who joined before the bot started tracking. The bot cannot tell whether a departure was voluntary, a kick or a ban
- A join or departure while DEFCON is below 3 or while moderation restricts the member, such as a quarantine or, for a join, a timeout, gets no greeting, also not once that ends
- Preview sends a sample for the invoking staff member in the current channel
- A delivery with an unknown outcome is never resent. One that Fluxer refused was not sent, such as a DM to a member with closed direct messages, which the recovery inbox leaves out
- The bot keeps in memory which routes are on, so joins, departures and member updates cost no greeting request while none is, and it learns of a change at once
- A channel greeting that NeonFlux may not post, or whose channel was deleted, waits and is tried again after a minute, then less and less often up to once an hour, until 24 hours have passed since the first try. All greetings of the channel wait together. The bot posts one note with the fix, where it posts its note on joining, and another only after a greeting went out in that channel again or after a restart
- While the [newcomer checklist](#newcomer-checklist) is on, the welcome or DM route it names ends with the checklist and a line naming `!onboarding`. When the greeting is too long for both, only that line is added, and nothing when even that does not fit in 2,000 characters
- One delivery pass considers at most 20 due greetings and reads at most ten pages of waiting greetings. Greetings beyond that continue a minute later. While DEFCON is below 3 a greeting queued before that waits without Fluxer requests and is checked again every ten minutes, so it is sent up to ten minutes after DEFCON is 3 again, if its 24 hours have not passed. A verified greeting goes out when the member passes verification. It waits up to 30 days for that, whoever lets the member in: The web check, staff on the dashboard or someone who gives them the access role by hand. Until then it is only checked every ten minutes, and every six hours after its first day, so it can lag that long when a disabled, unpublished or edited rules panel becomes usable again

## Tickets

Tickets start disabled. Owners and Administrators configure categories, conversation visibility, an optional native parent category, up to 250 dedicated support roles, as many as Fluxer allows in a server, up to 25 intake questions of at most 200 characters and canned replies that follow publishing templates. A canned reply sends its template's latest content, or the copy saved when it was set once the template is deleted or no longer valid. A category takes any number of canned replies, up to 256 KiB of them together because they are stored with the category, and a ticket sends the ones its category has at that moment. When a category is deleted, its open tickets keep the canned replies it had until a new category of that name replaces them. Ticket support roles are separate from moderation staff roles. A category with no support roles leaves staff access to Owners and Administrators

```text
!ticket help
!ticket module on|off
!ticket retention <1..365 days>
!ticket categories [next]
!ticket settings
```

Ticket commands work in server channels and in a DM with NeonFlux. Text that only part of the server may read answers outside a DM only in a channel that keeps everyone else out. Public category descriptions never show questions or canned content

| Answer | Where it answers |
| --- | --- |
| Staff notes and `!ticket intake` | A DM, or a server channel only the ticket's support roles and NeonFlux can see. Never a ticket channel, because the requester reads it |
| Transcripts | A DM, the private ticket channel, or a server channel only the ticket's support roles, its requester and NeonFlux can see |
| `!ticket list` | A DM lists every ticket the member can see. A server text channel lists only the tickets whose readers include everyone who can read that channel, and says when it left some out |
| `!ticket show` | A DM, the ticket's own channel, or a server text channel that would list the ticket |
| `!ticket answer`, `review`, `submit` and `cancel` | A DM only, because they carry intake answers |

A server channel counts when the everyone role is denied View channel there and every role or member allowed to view it belongs to that audience. Administrators see every channel. Threads and forum posts never count

```text
!ticket category create <name> private|public #parent|none @support-roles...|none
!ticket category show|delete <name>
!ticket category set <name> description "text"
!ticket category set <name> visibility private|public
!ticket category set <name> parent #category|none
!ticket category set <name> staff @roles...|none
!ticket category set <name> mention on|off
!ticket category set <name> enabled on|off
!ticket question <category> add <question>
!ticket question <category> set <1..25> <question>
!ticket question <category> remove <1..25>
!ticket question <category> clear
!ticket canned <category> set <name> <publishing-template>
!ticket canned <category> remove <name>
!ticket canned <category> list [next]
```

Members open a ticket with `!ticket open` in a server channel or a DM, or by reacting to a ticket panel. The questions always go to the member's DM, and a server channel gets only a line that the intake started there. When NeonFlux cannot open the DM, no intake is made and the reply, or a note under the ticket panel for 15 seconds, asks the member to allow direct messages from the server. Without a category name the one category that is on opens, and otherwise the categories are listed. Intake shows who will see the conversation before any answer is entered and again before submission. Each answer allows 2000 characters and stays private even when the conversation channel is public. A category change after an intake starts makes submission fail instead of silently changing that intake

```text
!ticket open [category]
!ticket answer <intake-number> <1..25> <answer>
!ticket review|cancel <intake-number>
!ticket submit <intake-number> private|public
```

After `!ticket open`, the bot asks the first question. While a member has exactly one open intake, any DM from them that is not a command answers the current question, and the bot replies with the next one. Once every question is answered, it says how many are answered and who will see the conversation, then waits for a plain-word reply. `!ticket review <intake-number>` shows the answers:

| Reply          | Effect                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| Any other text | Answers the current question                                                                                |
| `back`         | Clears the previous answer, or the last one at the confirmation step, shows it and asks that question again |
| `send`         | Creates the ticket for the shown audience, once every question is answered                                  |
| `cancel`       | Cancels the intake                                                                                          |

The words match without regard to case. An answer with an attachment or sticker is refused, because answers keep text only, and an answer over 2000 characters gets a reply naming the limit. With more than one open intake, a plain DM gets one reply that names each intake, with its server in multi-server mode, and the `!ticket answer` command, instead of a guess, while `cancel` stops the one the member was asked about last. Asking for a category again goes on with its unfinished intake and sends the current question, unless the category changed or the member rejoined, which cancels it and starts a new one. While the backend cannot say whether a DM answers an intake, a member who was asked a question within a day learns once that the message was not saved. Without an open intake, a plain DM gets [one line a day](#commands-in-dms) that says where commands work. A plain DM costs one backend read to look for an open intake, and none for five minutes after a read that found none, unless the member opens one meanwhile

Owners and Administrators can post a ticket panel for a category in a text channel

```text
!ticket panel <category> #channel
!ticket panel <category> remove
!ticket panels [next]
```

A panel shows the category's name and description and asks members to react with 🎫. NeonFlux checks that it can view, send, add reactions and read history in the channel, posts the panel once, reacts with 🎫 and saves it. A post whose result is unknown is never repeated, and the reply asks staff to check the channel. Each category has one panel, so a new panel replaces the old one and NeonFlux deletes the old message once. Removing a panel, or deleting its category with `!ticket category delete` or on the dashboard, deletes the panel message once. When someone clears the panel's reactions, NeonFlux puts its 🎫 back. A member's 🎫 sends them a DM that names the category and server, opens the intake there with its first question and removes the member's reaction once. Refusals, such as a full intake limit, go to the DM. Without a DM nothing is posted and the reaction is still removed, so the member can react again once they allow DMs. When Fluxer does not answer the read of the member, the reaction is removed and a DM asks to react again. A new description, from chat or the dashboard, is written into the posted panel. A panel the backend refuses to save is deleted again. After a start or a lost connection NeonFlux looks at each panel for 🎫 it missed, opens an intake for up to 10 of them and removes the rest, up to 100 in all. That needs Manage messages, because without it a 🎫 stays after every request. NeonFlux reads a server's panels on the first reaction after it starts and then keeps them in memory, so reactions on other messages cost nothing

Staff work in the ticket's own channel, where the ticket number may be left out of `show`, `claim`, `unclaim`, `priority`, `reply`, `add`, `remove`, `close` and `reopen`. Requesters can read their own tickets and close or reopen them. Staff can also open a ticket for a help post's author with `!escalate`, see [forum help desk](#forum-help-desk)

| Command | Who | Behavior |
| --- | --- | --- |
| `!ticket list [closed] [next]` | Staff, requester | List visible tickets, 10 per page, open ones first and then the closed ones, or only the closed ones. Each page looks through the 25 newest of either kind before it, so a page can be empty with a `next` line. Outside a DM it lists only the tickets whose readers cover the channel |
| `!ticket show [ticket]` | Staff, requester | Show the ticket's state, people, category, priority, channel and transcript, and what stops it: A deleted channel, a close that stopped halfway or a person the channel lets in who is not part of the ticket |
| `!ticket intake <ticket>` | Staff, requester | Show the private intake answers |
| `!ticket attempt <ticket> [attempt]` | Staff, requester | Show what the ticket's last action did, or one numbered attempt |
| `!ticket claim\|unclaim [ticket]` | Staff | Take or release the ticket |
| `!ticket priority [ticket] low\|normal\|high\|urgent` | Staff | Set priority |
| `!ticket reply <text>`, `!ticket reply <ticket> "text"` or `!ticket reply [ticket] canned <name>` | Staff | Post a reply in the ticket channel. After a ticket number the text needs quotes, since the number could belong to it |
| `!ticket note <ticket> add <text>`, `list [next]` or `show <note>` | Staff | Private staff notes, kept apart from intake and channel history. The list shows 5 notes per page as short snippets, and `show` reads one in full |
| `!ticket add\|remove [ticket] @user` | Staff | Let one more member into an open private ticket, up to 10, or take them out. They can read the whole channel and write until the ticket closes, and no ticket command answers them |
| `!ticket close\|reopen [ticket]` | Staff, requester | Remove or restore send access |
| `!ticket reconcile <ticket>` | Staff, requester | Recheck a partial close, reopen or create against the live channel |
| `!ticket transcript <ticket> capture` | Staff, requester | Bring the ticket's transcript up to date in the background |
| `!ticket transcript <ticket> list [next]` | Staff, requester | List stored transcripts, 10 per page |
| `!ticket transcript <ticket> show <transcript> [next]` | Staff, requester | Read a transcript in 1500-character pages |
| `!ticket transcript <ticket> file [transcript]` | Staff, requester | Send a whole transcript as text files of at most 4 MiB each, the ticket's own transcript when no number is given. In a server channel NeonFlux needs Attach files there |
| `!ticket delete <ticket> confirm [anyway]` | Owner, Administrator | Delete the closed ticket channel and release it. It waits while the closing transcript is being saved, and needs `anyway` when that transcript could not be saved |
| `!ticket erase <ticket> confirm` | Owner, Administrator | Erase stored intake, notes and transcripts |
| `!ticket abandon <ticket>` | Owner, Administrator | Release the requester's slot after a channel creation whose result stayed unknown |

Creation sets the full conversation audience in the first channel request, and the introduction names the
requester, the category and the command for the intake answers, never an answer. It mentions up to 20 of the category's
support roles and notifies nobody else. A new category does that, and `!ticket category set <name> mention off` stops it.
Fluxer notifies a role that allows mentions, or any role while NeonFlux has Mention everyone. Close removes send access for everyone and the requester, including sending in the ticket's
threads and starting new ones, as far as NeonFlux holds those thread permissions server-wide. Reopen restores the
recorded permissions and leaves unrelated ones untouched. Members added with `!ticket add` have an overwrite of their
own, so a close takes the right to write from them first and a reopen gives it back. When that fails for one of them, the
answer names them, and `!ticket add` does it again. A bot, the requester and a jailed member are refused, and so is a public
ticket. Fluxer lets NeonFlux lift a denial only of permissions it
holds in the channel, so a close first allows NeonFlux itself the thread permissions it holds there, unless it is an
Administrator. Another role or member that was not added with `!ticket add` and is allowed to send or post in threads blocks closing until staff remove that grant, and one who can
see a private ticket blocks replies, closing, reopening, deleting and the transcript. Each refusal names them. Staff may change
the requester's own right to write by hand, and closing then starts from what the channel allows at that moment.
Staff keep send access, and Administrator permission still bypasses these overwrites. Renaming or moving a ticket
channel does not block replies, close, reopen or delete

When Fluxer reports a ticket's channel as deleted, the ticket retires at once and frees the requester's slot.

If close, reopen or creation is interrupted, the ticket stays unresolved until `!ticket reconcile` confirms the live
state. NeonFlux never retries an operation with an unknown result or searches for a channel by name. When reconcile
finds a first close or reopen step unchanged, the ticket returns to the state it had, open or closed, while an unchanged
second step keeps the first step's progress. When an established ticket's channel is confirmed gone, for example deleted
by hand, reconcile retires the ticket and frees the requester's slot, even after retention removed its last action, and
the stored bodies start their retention period. A creation or delete that was never confirmed keeps its own rules. A
ticket closed before NeonFlux allowed itself the thread permissions may still fail to reopen with a permission error.
Give NeonFlux the missing permission, or delete the channel and reconcile the ticket. After `!ticket abandon`, the
server needs a check for a leftover channel. Erasing such a ticket also releases the slot but keeps protection for a channel
that might exist

Private bodies require current server membership, the ticket's recorded requester and support-role access and native view and history permission. A requester who rejoins with the same account regains access. Deleting a channel needs explicit confirmation, a successful delete response and a fresh check that the channel is gone

Closed ticket bodies expire after 30 days by default, configurable from 1 through 365 days. Reopen is unavailable after expiry or erasure. Erasure removes stored copies only and never deletes messages already sent. Body retention never deletes native channels

Every close brings the ticket's transcript up to date in the background, and so does `!ticket transcript <ticket> capture`. NeonFlux reads the ticket channel and each of its public threads, active or archived, from where the transcript left off, so closing again after a reopen adds only the new messages. Each message keeps its author's name and ID, its time, its text, the name, size and link of each attachment, the text of each embed and the names of its stickers. Attachment links work while Fluxer keeps the files. Private threads are left out, because their members need not match who can read the transcript. The ticket channel's introduction says that a transcript is saved when the ticket closes

Saving reads only and never posts. A save that fails, usually for a missing View channel or Read message history permission or because someone outside a private ticket's readers was given access to its channel, is tried again every 10 minutes, and after 6 tries `!ticket show` names the fix and the capture command. A ticket channel that is gone ends the save with what it holds. Transcripts saved by earlier captures stay readable. To share a public summary, write a separate publishing draft, because private content is never copied automatically

## Message leveling

Owners and Administrators configure message XP with `!level`. Current members can read `!rank` and `!leaderboard`. Rank cards are native embeds, replies never notify anyone, and cards and leaderboards show members as mentions without storing display names or avatars

Leveling starts disabled with 15 XP per eligible message and a 60-second cooldown. Level N needs `100 * N²` lifetime XP, up to level 1000. Scores belong to the account in this server and survive leaving and rejoining. While leveling is off, messages cost no leveling backend call: after the backend answers that leveling is off, the bot sends no XP candidates for ten minutes, or until a `!level` or `!preset` command or a leveling or preset change on the dashboard. Turning leveling on from either, or by restoring a backup, takes effect immediately

| Command                                               | Behavior                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!level help`                                         | Show the common forms. `!level help all` lists the rest                                                                                                                                                                                                                                         |
| `!level config`                                       | Show the status, the rate, which channels earn XP, how many excluded channels, excluded roles and role rewards are set, and where level-up messages go                                                                                                                                          |
| `!level config only\|channels\|roles\|rewards [next]` | List the channels that earn XP, the excluded channels, excluded roles or role rewards, 10 per page                                                                                                                                                                                              |
| `!level module on\|off`                               | Start or pause XP and new reward grants                                                                                                                                                                                                                                                         |
| `!level rate <1-100 XP> <15-3600 seconds>`            | Set XP per message and cooldown                                                                                                                                                                                                                                                                 |
| `!level voice <1-100 XP>\|off [1-10000 daily XP]`     | Give XP for every 5 minutes in a call, see [voice XP](#voice-xp), or stop. Without a daily XP the cap is 48 times the amount, which is 4 hours                                                                                                                                                  |
| `!level only channels <IDs...\|none>`                 | Let only these channels and their threads earn XP, up to 500, Fluxer's channel limit per server. `none` lets every channel earn XP again. Excluded channels and roles still apply. A category is refused, since it holds no messages. Set a list longer than one message holds on the dashboard |
| `!level exclude channels\|roles <IDs...\|none>`       | Replace the exclusion list, up to 500 channels or 250 roles, Fluxer's limits per server. A category is refused, since it holds no messages. Set a list longer than one message holds on the dashboard                                                                                           |
| `!level announce off\|here\|#channel [rewards]`       | Turn level-up messages off, post them where the member leveled up or in one text or announcement channel of this server. `rewards` posts only for levels with a reward role                                                                                                                     |
| `!level rewards stack\|replace`                       | Keep earlier earned reward roles (`stack`, default) or keep only the single highest earned reward role (`replace`)                                                                                                                                                                              |
| `!level map <1-1000 level> @role`                     | Add a reward role, up to 250 mappings, as many as a server has roles                                                                                                                                                                                                                            |
| `!level unmap <level>`                                | Remove one mapping                                                                                                                                                                                                                                                                              |
| `!level clear [confirm]`                              | Preview, then clear all mappings                                                                                                                                                                                                                                                                |
| `!level correct @user <0-100000000 XP> <reason>`      | Set an absolute XP value with an audit entry                                                                                                                                                                                                                                                    |
| `!level reset member @user <reason> [confirm]`        | Preview, then reset one member                                                                                                                                                                                                                                                                  |
| `!level reset server <reason> [confirm]`              | Preview, then start a new season for everyone                                                                                                                                                                                                                                                   |
| `!level status`                                       | Show pending and blocked reward work, and how many member records exist, including members who now have no XP                                                                                                                                                                                   |
| `!level reconcile [@user]`                            | Queue a reward check for the server or one member. For a member it first records what Fluxer shows for a reward role change that was not confirmed, one change per command                                                                                                                      |
| `!level audit [next]`                                 | Read correction and reset audits, 10 per page                                                                                                                                                                                                                                                   |
| `!rank [@user or user ID]`                            | Show XP, level and rank                                                                                                                                                                                                                                                                         |
| `!leaderboard [next]`                                 | Show 10 rows ordered by XP                                                                                                                                                                                                                                                                      |

Reasons need no quotes. A reset's final word `confirm` confirms it, and the words before it are the reason, so the preview prints the exact command to send. Corrections apply in the order their commands were sent, so an older correction that arrives late is rejected. `!leaderboard next`, `!level audit next` and `!level config <list> next` continue where the member's last page in that channel ended. Rows can shift between pages while XP is awarded. After a server reset, `!leaderboard next` reports the change and forgets its place, so start again with `!leaderboard`. Rank is exact for every member: One plus the members with more XP this season. Members with the same XP share a rank, so the ranks run 1, 2, 2, 4, and the card shows `#26` or, for a member who shares it, `#26, tied with 996 others`. Members with zero XP are unranked. Members who left keep their score, but are in no leaderboard, rank or tie until they return. The bot reports joins and leaves once a minute while leveling is on, and a leaderboard page that would show someone Fluxer no longer has in the server takes them off and is read again. A server that used leveling before exact ranks existed counts its members in the background, 200 at a time, and until then `!rank` answers `Counting, try again in a minute` and `!profile` shows only the level

XP comes only from human ordinary or reply messages in the configured server that pass existing protection and command gates. Bots, system messages, webhooks, DMs, edits, prefix commands and empty text earn nothing. Duplicate text within ten minutes earns nothing. Candidates wait in a memory queue of at most 1,000 accounts with one waiting message for each member. A restart loses the messages waiting at that moment, and a full queue skips a message and counts it in the ten-minute cost line. A message inside a member's cooldown is skipped without a backend call, because it could not earn

Level-up messages start off. When on, a member who reaches a new level gets one plain message such as `@member reached level 5`, whose mention notifies nobody, in the channel or thread of the message that earned it or in the chosen channel. They are best effort: a dropped award or a message NeonFlux cannot send means no message and is never tried again. A server whose optional work is paused earns no XP, so it sends none

Leveling never stores message text, display names or avatars. It keeps account and message IDs, timestamps and a keyed digest for duplicate detection, retained for ten minutes. Correction and reset audits keep actor, target, XP before and after, reason and time for 180 days

Reward roles use the shared safe-role checks, so NeonFlux needs Manage roles and a role above each reward. By default (`stack`), rewards are cumulative and a member keeps earlier roles as they level up. In `replace` mode (`!level rewards replace`), a member holds only the single highest earned reward role and NeonFlux removes lower leveling rewards it granted itself. Collection itself does not need Manage roles. Awards, corrections, resets, mode switches and mapping changes mark an account for a reward pass, and a failed role change keeps the account marked for a later pass without blocking other roles. A reward whose role was deleted is left out, and giving the level another role checks its members again. While DEFCON is below 3, which refuses new reward grants, an account that is left unsettled only because the backend refused its role changes, which DEFCON does for additions, is tried again after an hour instead of a minute, and setting DEFCON to 3 makes it due at once or within a minute. A removal refused for another reason while DEFCON is below 3 also waits the hour, and so does a role that staff first have to move below NeonFlux or one for a member who has not accepted the rules, is quarantined or is jailed. Once the member is free again, the check comes due within a minute. Any other failure is tried again after a minute. Turning leveling off keeps existing rewards, while clearing mappings, resets and demotions still remove rewards NeonFlux granted. A server reset hides old scores at once. A rejoining member keeps XP but must earn role ownership again through a new message or `!level reconcile @user`. NeonFlux removes only roles it granted and confirmed, and preserves roles granted any other way

### Voice XP

Voice XP is off until `!level voice` or the dashboard sets it. A member earns the chosen XP for every 5 minutes in a call. Time counts only while at least two people in the same channel are active, which leaves out bots, anyone muted or deafened by themselves or the server, anyone kept from speaking in a Stage channel, and the server's AFK channel. Shorter stretches add up while the member stays in a call, and what is left of 5 minutes goes when they leave

Excluded channels and excluded roles apply. `!level only channels` is about messages and does not limit calls. Members who are timed out, quarantined or jailed earn nothing, and nobody earns below DEFCON 3. The daily cap counts voice XP alone and starts again at midnight UTC. Levels, reward roles and the leaderboard use the same score as message XP. A level reached in a call is posted only when level-up messages go to a chosen channel, since a call has no message to answer

The bot counts in memory from the voice states Fluxer already sends, so voice events cost nothing. While anyone counts, it sends one backend request per server every 5 minutes, or one per 100 members. A server nobody talks in sends none, and the first answer that voice XP is off stops the counting until a leveling change. Each request has an ID, so one whose answer was lost is sent again once without crediting anyone twice, and the backend never credits a member for more time than passed since their last credit. A restart loses the minutes that were not sent. The bill guard pauses voice XP with message XP, and the time counted meanwhile is dropped

## Events and RSVPs

Events start disabled and use `!event`. Owners and Administrators manage definitions. Current members read published events and RSVP in the event's destination channel, and `!event list` lists them. The owner and Administrators read `!event show` and `!event dates` from any channel, while everyone else is told the event's channel. Attendee lists show members as mentions, and replies never notify anyone. DMs cannot run event commands

Commands name an event by its name, in any letter case. A new event follows this flow, with the channel, date and zone of the event

```text
!event create study #channel "Study group" "Bring your questions"
!event time study 2030-06-03T18:00 Europe/Berlin 60 reject
!event repeat study weekly 1 4
!event dates study
!event module on
!event publish study
```

| Command | Behavior |
| --- | --- |
| `!event list [past] [next]` | List the events in this destination that are not over by their next date, 10 per page. `past` lists the cancelled and completed ones, newest first |
| `!event show <name>` | Read one event |
| `!event dates <name> [next]` | List the dates with their numbers from the earliest date that has not ended, 10 per page, shown in each reader's own timezone |
| `!event attendees <name> <date> [next]` | List attendees and the waitlist, 10 per page |
| `!event rsvp <name> [date] going\|maybe\|not-going\|none` | Set or clear the member's RSVP for the date with that number, or without a number for the event's next date that has not started and is not cancelled. The reply names the date |
| `!event mine` | List the member's Going and Maybe RSVPs for this destination's events whose date has not ended, soonest first, at most 20, each with the event's name and whether the member is on the waitlist |
| `!event create <name> #channel "title" ["description"]` | Create a draft event with a name of up to 32 lowercase letters, numbers, underscores or hyphens that no other event of the server uses. The title has up to 256 characters and the description up to 1000, each on one line |
| `!event time <name> YYYY-MM-DDTHH:mm <IANA zone> <minutes> [reject\|earlier\|later]` | Set the first occurrence. A single date lasts any number of minutes from 1 and ends by 9999-12-31, and a date of a repeat lasts up to 259200 minutes (180 days), the window repeats store dates in. `!event repeat` checks this again |
| `!event repeat <name> off\|daily\|weekly <interval> [<count>\|until YYYY-MM-DD\|ongoing]` | Set repetition. Without an end the event repeats until it is cancelled |
| `!event move <name> <date> YYYY-MM-DDTHH:mm [reject\|earlier\|later]` | Move one date that has not started to a new start in the event's zone. It keeps its number, length, replies, seats and waitlist |
| `!event title <name> "title" ["description"]` | Change the text |
| `!event destination <name> #channel` | Move a draft event to another channel |
| `!event template <name> <template>\|off` | Use a snapshot of the publishing template as it is now |
| `!event capacity <name> off\|<seats>` | Limit Going seats |
| `!event reminders <name> off\|<minutes> [minutes …]` | Set up to 20 reminder offsets in minutes before the start. A single date is stored when it is set, so its reminder can come any time before it, and a reminder whose time has already passed is skipped, never sent late. A repeat's reminders are 1 to 257760 minutes (179 days), since its later date is stored once it is 180 days ahead. A repeat with more than 26 dates stores its next 26 and adds each later date with its reminders as an earlier one starts, so its reminders reach at most 26 dates ahead less one day, such as 36000 minutes (25 days) for a daily repeat. A longer reminder, or a repeat change that would need one, is refused with that reason |
| `!event publish <name>` | Publish the card. On a published event it posts the card again once the bot found its message, or the forum post that held it, deleted, or when the first send failed. Answers, dates and a discussion thread stay, answers given on the old card count on, and in a forum the card gets a new post. While the card stands, the reply links it instead |
| `!event cancel <name>` | Cancel the event |
| `!event status [<name> [next]]` | Show the module, or one event's card and reminder outcomes |
| `!event reconcile <name> [post-number]` | Recheck a known card or reminder message |
| `!event forget <name> [confirm]` | Remove settled event data. A large event finishes in the background |
| `!event module on\|off` | Turn the module on or off |
| `!event threads on\|off` | Turn discussion threads on or off for events published afterwards |
| `!event mentions on\|off` | Choose whether reminders mention the members who are going. It starts on |

Date numbers count across the whole server, so `!event dates` shows the number of each date. A date keeps its number when its time changes. Without a number, an RSVP answers for the event's next date that still takes RSVPs. When no date does, NeonFlux says so and names `!event dates`. Going takes a seat or the next waitlist place. Repeating Going keeps the member's place, and withdrawing then choosing Going again counts as a new answer. Maybe, Not going and None use no seat. RSVPs close at start or cancellation. Waitlisted members are promoted only while they are still members with access and pass verification, timeout and quarantine checks. A member whose reaction lands on the waitlist gets one DM that says so, at most once an hour for each date, and one when they get a seat. Members who leave lose their seat. A server where nobody answered an event asks the backend about that once an hour, not at every leave

Times use an exact local minute and an IANA zone, and wall-clock times hold across offset changes. The first date may be
any time ahead. A repeat ends after a number of dates, on a date (that day's date included) or never. It stores up to
its next 26 dates within 180 days, counted from the first date while that is further ahead, and adds the next date with
its reminders as each starts. A first date whose local minute does not exist is rejected, and a repeated one is rejected
unless `earlier` or `later` is chosen. A later date whose local
time does not exist, or repeats while the event uses `reject`, is skipped, never guessed, and `!event show` names it.
Capacity cannot drop below the Going attendance of a date that has not started

A published event's time can change until it is cancelled or completed, also after members replied. `!event time` and
`!event repeat` give the dates that have not started the new times in order, and each keeps its number, replies, seats
and waitlist order. New dates are added, and open dates past a shorter end are cancelled with their replies kept for 30
days. Started and completed dates never change, and a draft simply takes the new dates. Once a repeat's first date has
started, `!event repeat` continues from its next date that has not started, with a count counted from there, and
`!event time` keeps the dates a count has left. Once every date of a counted repeat has started, no date is left to
move, so `!event time` is refused and `!event repeat` sets a new repeat from the date the series would come to next.
Reminders follow the new times and the card is edited. Members who replied Going or Maybe to a date a change moved or
cancelled get one DM per change that lists
their dates, up to 5 and then a count with a pointer to `!event mine`. After `!event cancel` the DM says that the event was cancelled and names the first date they had replied to. A member who left or joined again since replying is
not told. The DM has mentions off. NeonFlux counts each
member as told before it sends, so a DM is never sent twice, and one that fails is counted and not retried. A change
before a notice began going out joins it and keeps the time members know, so a date moved back in time tells nobody. A later change gets its own notice once that one is done. Members the first notice had not reached yet hear of the latest time from it, so no member hears of
one change twice. Notices wait while events are off or DEFCON is below 3, and a date that starts
before its notice goes out is left out. `!event status <name>` shows how many members were told and how many could not be reached

Each event has one protected publishing card that follows publishing limits. The card shows the event's next date
that has not started, which is the one its reactions answer, and how it repeats, and ends with an RSVP line, such as ``React ✅, ❔ or ❌, or send `!event rsvp study going` or `maybe` here``. NeonFlux adds ✅ (Going), ❔ (Maybe) and ❌ (Not going) to each published card so members can RSVP in one click, even in a read-only announcement channel. Switching a reaction updates the RSVP and removes conflicting reactions when NeonFlux holds Manage messages, and removing a reaction clears a reaction-set RSVP without touching command-set RSVPs. After a start or a lost connection the bot reads each open card once and follows up to 100 members whose reaction changed meanwhile, of one emoji each. On a repeat that runs for more than a month, a reaction without an answer may belong to an earlier date and is left alone, unless the bot cleared the card for the date it shows. A reaction that could not be recorded, because Fluxer or the backend did not answer, stays on the card, and the bot reads that card again a minute later. One that is refused is taken back with a note under the card that goes after 15 seconds. When a moderator clears a card's emojis, the bot puts its own back, and the answers stay

When a date of a repeat starts, the bot takes the members' ✅, ❔ and ❌ off the card, edits it to the next date and adds its own three again. The answers stay with the dates they were given for. Without Manage messages the reactions stay and the card still moves on. A cancelled event's card says so and asks for no more answers. A card the bot cannot change is tried again with growing waits, up to six hours, and one whose message is gone waits for `!event publish`

A reminder's
RSVP line names its date's number. A card whose template leaves no room within the embed limits is posted without the
line. The line uses the server's prefix when the card is posted or edited, so after a prefix change an existing card
shows the old prefix until the event changes. `!event show` names the next date that has not ended, or says none are left. Event changes edit
the card, and RSVPs do not. `!publish` cannot edit or forget event cards. Reminders mention up to 50 members with a seat on their date, whom they notify, unless `!event mentions off` turned that off. They default to 1440 and 60 minutes
before start, are skipped if already past due on activation and must send before the event starts. Automatic cards and
reminders send as NeonFlux and need its channel permissions, the module switch and a DEFCON level that
allows them. DEFCON 2 pauses automatic sends and public RSVPs. A reminder that comes due while events are
off or DEFCON is below 3 waits without requests and goes out when they allow it again, if its five minutes have not
passed. Turning events off never deletes or edits posted messages, and cancelling an event changes only its card, which then says so. A send with an unknown result is never repeated, so use `!event status` and
`!event reconcile` to recover it

An event's destination can be a forum or media channel. Its card then becomes the first message of a forum post named after the event, reminders go into that post, and members and staff run event commands in any post of the forum. In a text or announcement channel, commands stay in the channel itself

Commands sent in a thread count as in the channel that holds it, so members can answer in an event's discussion. Discussion threads start off. With `!event threads on`, each event published afterwards gets a discussion thread on its card once the card is sent, named after the event and archived after a week without messages. In a forum the post is the discussion. Once the last occurrence ends or the event is cancelled, NeonFlux archives and locks the thread or post, so a repeat with no end keeps its discussion open until it is cancelled. It created both, so it needs only Create public threads, which `!health` checks while threads are on. A thread that cannot be started or closed is tried again every minute, and starting one twice is not possible, because a thread started on a message takes the message's ID. Threads that were open when the setting is turned off still close after their event

A server keeps at most 50 events that are not cancelled or completed. RSVPs expire 30 days after an occurrence ends or is cancelled, the record of each ended or cancelled date with its reminders after 180 days, and ended event history after 180 days. No message bodies, member names or avatars are stored

## Birthdays and membership anniversaries

Members opt into public birthday and membership-anniversary posts with `!milestone` in a verified one-to-one DM with NeonFlux. Birthdays take only `MM-DD`, including `02-29`, with no year or age. Anniversaries use the member's actual join time, never a supplied date. The module and both routes start disabled

```text
!milestone help
!milestone me
!milestone birthday set 02-29 confirm #celebrations
!milestone anniversary on confirm #celebrations
!milestone remove [birthday|anniversary]
```

Consent names the configured public channel as a mention, ID or name. A personal command sent in a server channel gets private instructions and is not stored, but the message itself stays visible. `me` and `remove` work after leaving the server. Staff cannot enroll members or list birthday dates. If the destination changes, members must opt in again. The reply to that change says how many they are and holds a line for staff to post, since NeonFlux tells no member itself. A member can choose to show the month and day of their own birthday on their profile, as [Profiles](#profiles) describes

Owners and Administrators configure each route from a publishing template. A route follows its template by name, so an edit to the template reaches the next celebration right away. When the template is deleted or an edit makes it invalid for the kind, such as `{years}` in a birthday template, the route sends the copy saved when it was last configured. Templates can use `{user.mention}`, `{user}` and `{server}`, plus `{years}` for anniversaries. Birthday posts never show the date or an age. All milestone replies and previews are private. A post notifies only the member it celebrates, when its template mentions them. `!milestone status` sent in a server channel answers there with `Details sent by DM`

| Command                                                                                                        | Behavior                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `!milestone status [birthday\|anniversary [next]]`                                                             | Show configuration and limits, with the stored post records counted against their limit, or how many members signed up for one route and its posts, newest first. Birthday history leaves out due times and why a post skipped a clock change, so it never shows a date. `next` shows the following page |
| `!milestone configure birthday\|anniversary #channel <IANA zone> HH:mm earlier\|later\|reject template <name>` | Set a route                                                                                                                                                                                                                                                        |
| `!milestone preview birthday\|anniversary`                                                                     | Preview the post privately                                                                                                                                                                                                                                         |
| `!milestone enable\|disable\|clear birthday\|anniversary`                                                      | Control one route                                                                                                                                                                                                                                                  |
| `!milestone module on\|off`                                                                                    | Turn the module on or off                                                                                                                                                                                                                                          |
| `!milestone reconcile birthday\|anniversary <post>`                                                            | Recheck one known post                                                                                                                                                                                                                                             |
| `!milestone forget birthday\|anniversary <settled-post> [confirm]`                                             | Drop settled tracking without deleting the post                                                                                                                                                                                                                    |

Posts go out at the configured local time in the route's zone. February 29 celebrates on February 28 in other years.
Anniversaries count completed years from one. A late delivery still sends until local midnight, a post that failed before NeonFlux sent it is tried again until then, and a missed day does
not use up that year's birthday. Enrolling skips a celebration already due. Automatic posts send as NeonFlux and need
its channel permissions, the module switch and DEFCON 3. A post that comes due at DEFCON 1 or 2 waits
without requests and sends once DEFCON is set to 3 on its local day. A post that comes due while its route or the module
is off also waits without requests, and is skipped at local midnight or, if the switch was turned back on
first, as before that activation. Leaving the server ends consent. The bot checks consent when a member leaves or
rejoins, one member after the other without waiting. A check that failed is tried again at the next minute, and the
members behind it wait until then. It checks again before each post, not on other member updates such as role or
nickname changes

Removal deletes the enrollment and stored date. Posts already sent stay. A server allows at most 1000 enrolled accounts and 4000 retained deliveries. Settled tracking expires after 30 days, and a body-free record of each delivered year lasts 400 days so re-enrolling cannot repeat it

## Suggestions and voting

Owners and Administrators set up the disabled module with `!suggest configure #channel`, enable it with
`!suggest enable` and inspect it with `!suggest settings`. `!suggest configure none` clears the channel and turns
suggestions off. Members use the other commands in the configured destination

| Command | Who | Behavior |
| --- | --- | --- |
| `!suggest <text>` | Member | Post a suggestion of at most 2000 characters. It needs no quotes. One word, or a form with a typo such as `!suggest vot 5 up`, is answered with a hint instead of being posted |
| `!suggest submit <text>` | Member | The same, for a text that starts with a word of this table, such as `list` |
| `!suggest show <number>` | Member | Read text, author, state, counts and card status |
| `!suggest list [state] [next]` | Member | List up to ten suggestions. `next` shows the following page |
| `!suggest vote <number> up\|down\|clear` | Member | Set, change or clear the member's vote |
| `!suggest mine <number>` | Member | See the member's own vote |
| `!suggest withdraw <number> [confirm]` | Author | Withdraw permanently. Without `confirm` it asks first |
| `!suggest status <number> under-review\|planned\|completed\|declined <reason>` | Owner or Administrator | Change state with a public reason of at most 500 characters. The reason runs to the end of the command and needs no quotes. When someone other than the author changes it, NeonFlux sends the author a DM with the new state and the reason |
| `!suggest publication <number>` | Owner or Administrator | Show card delivery state |
| `!suggest reconcile\|replace <number> [confirm]` | Owner or Administrator | Recheck a known card, or replace one confirmed missing |
| `!suggest forget <number> [confirm]` | Owner or Administrator | Remove settled closed suggestion data. A suggestion with many votes finishes in the background |
| `!suggest recount <number> [next]` | Owner or Administrator | Count the card's 👍 and 👎 again, such as after NeonFlux was offline. It clears votes whose reaction is gone and counts up to 100 reactors a run, and `next` continues |
| `!suggest disable` | Owner or Administrator | Stop submissions, votes and cards and keep data |

A status change by someone other than the suggestion's author sends the author one DM titled with the new state, such as `Your suggestion #12 is now planned`, with the reason and the server's name. The reply to staff notifies nobody, and when the DM cannot be sent, for example because the author does not accept DMs from NeonFlux, the reply says so. Members vote by reacting 👍 or 👎 on the card or with `!suggest vote`, and NeonFlux adds both reactions to each new card. A vote follows the reaction the member holds. Adding 👎 while holding 👍 switches the vote and NeonFlux removes the 👍, and taking the last reaction away clears a vote a reaction set. A vote sent as a command stays until the member clears it or reacts again, so taking a reaction away never undoes it. Reactions pass the same checks as the command, and NeonFlux removes an added reaction it may not count, for example from a timed-out member, and says why in a note under the card that goes after 15 seconds. When a moderator clears a card's reactions, the votes they set are cleared and NeonFlux adds its two reactions again. A reaction changed while NeonFlux is offline counts at the member's next reaction change or when staff run `!suggest recount`. `!suggest mine` says when a vote came from a reaction. Under-review and planned suggestions accept votes. Completed and declined ones close voting and can be reopened with a reason until they expire. Withdrawn suggestions stay closed. Only the latest status reason, actor and time are kept. Self-votes count, and votes stay after the voter leaves. Editing or deleting a command message does not change the recorded text or vote

Cards show author, state, vote totals and the latest reason with mentions suppressed. While a suggestion takes votes, its card ends with a Vote line, such as ``React 👍 or 👎, or send `!suggest vote 12 up` or `down` here``, in the server's prefix. There is no public voter list, but database administrators can see voter IDs. Card updates are grouped for about five seconds and sent as NeonFlux, under its channel permissions, the module switch and DEFCON 3. At DEFCON 1 or 2 updates wait without requests and go out after DEFCON is set to 3. A card can lag behind the recorded state. Check `!suggest publication` before recovery. Once Fluxer reports the card's message gone, or its forum post while NeonFlux can still read the forum, NeonFlux stops updating that card, and `!suggest show` and `!suggest publication` say it was deleted. It needs explicit replacement with `!suggest replace`, which keeps the votes, and `!publish` cannot edit or forget suggestion cards. Forgetting data never deletes posted cards

The destination can be a forum or media channel. Each suggestion then becomes its own forum post, named after its number and text, whose first message is the card, and the post is the place to discuss it. Members and staff run `!suggest` commands in any post of the forum. The post carries one status tag that follows the suggestion's state: Under review, Planned, Completed, Declined or Withdrawn. Other tags on the post stay. When the destination is configured, NeonFlux adds the status tags the forum lacks, which needs Manage channels. When it cannot, because it lacks the permission or the forum would pass Fluxer's limit of 20 tags, the reply names the fix, such as removing some tags or adding the five by hand. Status tags must not be moderated, since NeonFlux applies them as the post's creator without Manage threads. A card edit reopens an archived post first. A locked post needs a moderator to unlock it before its card can change

Voting in a forum works the same way, with 👍 and 👎 on the card. A forum's default reaction is no vote. Members can submit either by creating a new forum post directly (NeonFlux registers the post automatically, posts the live numbered vote card inside the thread and applies the Under review status tag, needing Send messages in threads and Manage threads) or by running `!suggest submit` in any post of the forum (if Send messages is denied on the forum so only NeonFlux starts posts). When a member's post cannot become a suggestion, NeonFlux replies in the post with the reason, at most five times a minute on a server. After a start or a lost connection it takes in up to 20 posts of the last 23 hours it did not see, without such replies

Limits are 1000 staff and 10000 member commands a day, which keeps one server from flooding the shared backend. A server keeps any number of suggestions, and a suggestion takes any number of voters, by reaction or command. Closed suggestions expire after 180 days. A recount reads each emoji's reactors 100 at a time and counts at most 100 reactors whose vote differs a run, so one command stays short, and `next` goes on where it stopped

## Automatic message cleanup

Owners and Administrators use `!cleanup` to delete messages older than a chosen age in selected Text and Announcement channels. Send a command that names no channel in a Text or Announcement channel, since a thread, forum post or voice channel is refused. The module and every policy start disabled. A server can have cleanup in up to 500 channels, Fluxer's limit of channels in a server. Turning a channel's cleanup off keeps its slot. A channel keeps up to 8,192 excluded authors and 8,192 excluded messages, and a server up to 20,000 across its cleanup channels, since a backup and every cleanup change read all of them at once. Ages run from one hour through 365 days and are written like other durations, in any case, such as `60m`, `1h30m`, `30d` or `2w`. A total that is not whole seconds is refused

| Command                                                              | Behavior                                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `!cleanup help`                                                      | Show the common forms. `!cleanup help all` lists the rest                                                                      |
| `!cleanup configure #channel <age>`                                  | Create or replace a channel policy                                                                                             |
| `!cleanup show\|preview #channel`                                    | Show the policy, or check up to 50 older messages without deleting                                                             |
| `!cleanup list [next]`                                               | List configured channels, 10 per page. `next` shows the following page                                                         |
| `!cleanup status [#channel]`                                         | Show the module and channel count, or one channel's state and last run in a few lines                                          |
| `!cleanup status #channel messages [next]`                           | List links to the channel's handled messages with their outcome, 10 per page and newest first. `next` shows the following page |
| `!cleanup enable #channel [confirm]`                                 | Enable the policy, including existing old messages                                                                             |
| `!cleanup disable #channel`                                          | Stop new deletions and keep configuration                                                                                      |
| `!cleanup delete #channel [confirm]`                                 | Delete a disabled channel policy and its history. Works for deleted channels and at DEFCON 1                                   |
| `!cleanup module on\|off`                                            | Turn the module on or off                                                                                                      |
| `!cleanup exclude #channel author\|message add\|remove <id> [id...]` | Keep the messages of these authors or these messages. Several IDs or mentions, apart or split by commas, change at once        |

Only human messages of ordinary or reply type that are unpinned, older than the cutoff and outside every exclusion and publishing or panel protection are deleted. Anything with unknown pin state, author, type or time is kept. Preview counts unknown messages as skipped. Replies contain metadata only and suppress mentions

Automatic deletion runs as NeonFlux under the server automation policy. It needs View channel, Read message history and
Manage messages, the module and policy switches and a DEFCON level that allows it. It does not depend on the
Administrator who configured it. DEFCON 1 pauses new deletion. A pass runs at startup and whenever a policy is due. It
reads a channel's history 50 messages at a time and deletes each page's eligible messages with one bulk request, for up
to 10 pages per channel and 20 pages overall. A channel with history left is due again at once, which starts the next
pass about three seconds later, and other channels take their turn first. A page whose deletion failed or has an unknown
result ends the channel's turn, and the channel waits a minute before its next page. A channel whose sweep has read all
its messages rests 15 minutes before the next sweep starts, so a message that has just passed the age can wait that much
longer. Messages a finished sweep kept, such as those by bots or pinned ones, are read again once a day or after a change to the
channel's cleanup, so one that was unpinned goes within a day. A channel that cannot be cleaned waits 1, 5 and 15 minutes and
then 30 minutes between tries. When Fluxer says the channel does not exist, which is also its answer for one NeonFlux may not
see, its cleanup turns off, one note in the server says so and the recovery inbox lists it. A page saved more than 50 seconds before it is deleted, for example when NeonFlux restarted, is read again and
deleted message by message. A deletion with an unknown result is never retried

A policy also covers the channel's active threads, under the same age, exclusions and permissions. Each sweep reads the channel's own history first. When it reaches the end, it moves on to the oldest active thread of the channel that was created before the cutoff, since a newer thread holds no message old enough, and so on in order of creation until none is left. Each step costs one read of the server's active threads. Archived threads are left alone until a new message makes them active again, because NeonFlux does not reopen them. Preview samples the channel itself only. The same page budgets apply, so a channel with many threads takes more passes to finish a sweep

Deletion has no server-side pin check, so a message pinned just before deletion can still be removed. Cleanup stores
only IDs, authors, timestamps and outcomes, never message text or attachments. Records expire after 30 days, also those
of deletions that failed or have an unknown result. Such a deletion shows in the recovery list for a week and does not
keep the channel's policy from being deleted on the dashboard

## Metadata logs

Owners and Administrators extend `!logs` with metadata logging. Existing moderation log commands keep their meaning. Configure in a server channel. Status, category, override and counter reports sent in a Text or Announcement channel answer there. Event lists, records and delivery reports arrive in a private DM, since records hold message text from channels the channel's readers may not see. All these reads also work from a verified one-to-one DM. `!logs events list` and `!logs metadata overrides` show 10 entries a page, and `next` shows the following page

```text
!logs metadata help
!logs metadata status
!logs metadata categories
!logs metadata overrides [next]
!logs metadata module on|off
!logs metadata webhook-posts on|off
!logs metadata join-pings <@members and @roles>|none
!logs metadata route <category> <channel> [owner] on|off
!logs metadata clear <category>
!logs metadata event <event> <channel> [owner] on
!logs metadata event <event> off
!logs metadata inherit <event>
!logs metadata channels all [excluded-IDs]
!logs metadata channels <channel-IDs|none> <excluded-IDs|none>
!logs metadata channels add|remove <channel-IDs>
!logs metadata exclude add|remove <channel-IDs>
!logs events list [next]
!logs events show <record>
!logs delivery show|reconcile <record>
!logs metadata forget <record> confirm
!logs counters
```

Categories are the eight grouped streams across two tiers: `bot-config` (`settings`), `moderation`, `security`, `bot-health` (`operations`), `messages`, `members` (`membership`), `server` (`resources`) and opt-in `voice`. Legacy `audit` aliases route or clear the `audit-entry` catchall override, while unoverridden audit actions follow their natural group. The `security` category carries the [security alerts and invite logs](#security-alerts-and-invites) that `!alerts` turns on, plus lockdown and anti-nuke notices without double posting into the legacy moderation log channel. The `moderation` category delivers moderation cases and appeals when routed and stays synced with `!logs channel`. The module and every route start disabled, and unrouted categories drop in memory without gateway REST lookups or backend writes. A route's owner is the Owner or Administrator who receives its posts and must be able to view, send and read history in its channel. Without a named owner it is the member who ran the command (or the server owner automatically on the dashboard). Message events come from every channel except the excluded ones with `channels all`, or from only the listed channels, with up to 500 channels in each list. `channels add|remove` and `exclude add|remove` change one list without retyping it, and `channels add` needs listed mode. They and `channels all` take channels split by commas or spaces, and `channels all` without channels excludes none. A new server starts with every channel, and a server set up before this choice keeps its list. Message events are recorded only while the messages category or a message event override posts to a channel. DMs, private ticket channels, log channels and NeonFlux's own feedback are never logged. Send a change that names no channel in a Text or Announcement channel, since a thread, forum post or voice channel is refused

`!logs metadata status` is a summary: Whether the module is on, how many categories post to a channel, the number of event overrides, the message channels, the log channels that no longer exist and the log channels where NeonFlux currently lacks View channel, Send messages, Embed links or Read message history. It shows the stored record count only once 8000 of the 10000 records are in use. `!logs metadata categories` shows each category's channel and whether NeonFlux can post there. Replies and log post titles name events in plain words, such as Member joined or Audit: Member kicked. `event` and `inherit` take that name, in any case and with or without the colon, as in `!logs metadata event member joined off`, or the event code, such as `member-add` or `audit-entry:20`. `!logs counters` shows open tickets, stored moderation cases, stored metadata records by category and the log posts that are waiting, failed or not confirmed

The dashboard's Logs section configures the same settings, including per-event overrides for every event type and the forty-one audit actions, and the switch for what webhooks post. An event without an override uses its category route. An audit-action override, such as `audit-entry:20` for kicks, wins over the audit category. An enabled override sends even when its category is off, a disabled one suppresses the event, and `inherit` removes the override

Each category has a color: Bot Config amber, Moderation crimson, Security pink, Bot Health coral red, Messages cyan, Members green, Server blue and Voice emerald. Shade shows the kind of change, with the darkest tone for destructive actions. A member leaving is neutral and unattributed, while kicks and bans proven by the audit log use the darkest tone. Every Fluxer log post sets zero-ping `allowedMentions` so mentions in log embeds never notify members or roles

`!logs metadata join-pings` and **Notify when someone joins** on the dashboard are the one exception. They name up to 10 members and 10 roles, whom the post of a `member-add` record mentions in its text and notifies. That is the moment of the join, before any verification. A post that shares its message with other records notifies once, and a server's join posts notify at most once a minute, so a flood of joins stays quiet. A role that not everyone may mention needs Use @everyone/@here and @roles for NeonFlux

Each log post names the members, roles and channels of its record as mentions that notify no one and shows its time in each reader's timezone. Webhooks appear by their escaped name and ID, and by the ID alone when NeonFlux could not learn the name. Emoji, stickers and stage instances an audit entry names appear by their IDs. A channel permission entry names its channel and the role or member it is for. A message edit shows the author, the channel, a link to the message, the earlier and the new text in code blocks and the attachments. A deletion shows the author, the text and the attachments NeonFlux knew. A bulk deletion shows the count and the authors NeonFlux knew with how many messages each wrote, without text. Member, role, channel, server and thread changes show each changed value before and after, such as a nickname, the roles added and removed or the permissions a role gained and lost. Audit log entries show their reason and the values Fluxer recorded before and after, in words where Fluxer stores a number, such as a channel's type or a role's color. A new channel or role lists only what it was made with. Every post ends with its time and its record number, which `!logs events show` and `!logs delivery` take, and names who did it when Fluxer said so. Names and values are escaped, so text in them cannot fake a line or a mention, and a post that would exceed one embed shortens its text blocks with … and counts the change and attachment lines left out. A post leaves out what staff cannot use, such as event codes, where the record came from and an unknown cause, which the stored record keeps. Bot Config posts say where a change was made

Fluxer reports many changes twice, as an event and as an audit log entry that names who made it. The post of such an event waits two and a half seconds for the entry. When both go to the same log channel within 10 seconds and the entry shows every value of the event, only the entry posts, and `!logs events show` of the other record names it. Changed permissions of a channel have entries of their own, so the entry for its other values counts as showing every value. The same holds for NeonFlux's own bans, kicks and timeouts, whose case posts instead of the audit entry. A change without an entry, or whose entry comes late or shows less, posts as before. An update in which NeonFlux finds no changed value makes no record

Logged events cover member joins, updates and removals, role and channel changes, thread and forum post creation, changes and deletion, server updates, message edits and deletions and every action Fluxer records in its audit log, such as kicks, bans, role and member changes, invites, webhooks, emoji, stickers, pins, prunes and message deletions with the member who deleted them. An audit entry without a target, such as a prune, is logged without one. Thread events use the resources category with their own event types `thread-create`, `thread-update` and `thread-delete`, and name the parent channel. A thread change names the changed fields `name`, `archived`, `locked` and `tags` when NeonFlux saw the thread before, since Fluxer sends only the new state. A thread NeonFlux merely joins is not logged as created. Deleting a channel deletes its threads without separate events, so one `thread-delete` record counts the threads NeonFlux knew in that channel. Stage instance events use the resources category with event types `stage-create`, `stage-update` and `stage-delete`, naming the stage instance ID, stage channel, topic and privacy level. A stage update diffs `topic` and `privacyLevel` against the last stage state NeonFlux observed in receipt order, or marks earlier values unavailable and shows the current topic. Records keep IDs, times, proven actors or unknown attribution, the changed values above, message text up to 4000 characters per side, Fluxer's longest message, up to 10 attachment names and links, audit reasons and invite codes. Audit values whose names look like tokens, secrets or passwords are left out. Fluxer sends a deleted message's text but not an edited message's earlier text or the earlier state of a changed member, role, channel or server, so NeonFlux compares with what it saw last. It keeps the last 10000 messages and up to 8 MiB of their text for all servers together, and keeps a server's message text, never a DM's, while its message events reach a log channel. It also keeps the IDs of the last 10000 messages of other bots, webhooks and the system, never their text, since a deletion does not say whether a bot wrote it, so those deletions stay out of logs. It asks the backend about that when the server starts and after each logs change made in chat, on the dashboard or by a restore, and forgets the server's text only when the answer says its message events no longer reach a log channel. Reading logs, help and forgetting a record keep it. So an edit has no earlier text only for a message NeonFlux did not keep: One sent before NeonFlux started or while message events were not logged, one pushed out of the last 10000 messages or 8 MiB of text, or one sent before a lost connection to Fluxer or before its server became available or unavailable, since NeonFlux then forgets that server's messages because it may have missed their edits. It keeps up to 50000 roles, 20000 channels, 20000 members and 5000 servers, learns channels and members from their events and forgets a server's copies when the server becomes available or unavailable. A change NeonFlux has no earlier copy of says that earlier values are unavailable. Settings records cover moderation and log settings, security and DEFCON, metadata configuration and changes saved on the dashboard

Logs always post as NeonFlux and never go through a webhook. A webhook message shows the name on its author, which a webhook may change for each post. An audit entry or a security alert about a webhook shows the name the entry recorded, then the last name NeonFlux learned from an entry or a read, of up to 5,000 per server, then one read of the webhook, which needs Manage webhooks, when logs are not known to be off. A failed read shows the ID

Edits and deletions of webhook messages are logged as `webhook-message-update` and `webhook-message-delete` in the messages category, with the webhook's name as the author. NeonFlux keeps a webhook message's text under the same limits as a member's, and only while that server's message events reach a log channel, so a server whose message events are not logged pays nothing for them. Each server records up to 30 of these at once and then one a minute, so a status webhook that edits one message all day costs at most 1,440 records a day, and the bill guard pauses them. A skipped edit still updates the kept text, so the next logged edit shows it as the earlier text. These records have no member author, so `!mydata` does not list them, and they expire after 30 days like other message records. A bulk deletion counts webhook messages but names no webhook. Other bots, system messages and NeonFlux's own posts stay out. NeonFlux creates no webhooks of its own

`!logs metadata webhook-posts on|off` also logs what webhooks post as `webhook-message-create`. It starts off, and while it is off a webhook's message costs no backend call and no read. While it is on, each server records up to 30 posts at once and then 30 a minute, and skips the rest, which count as skipped optional work. The bill guard pauses it. Excluded channels, listed mode, ticket channels and log channels apply as they do for member messages, so a webhook posting in a log channel cannot make a loop. A channel the backend answered as excluded for one of these events is remembered in memory until the next logs change, so a webhook there spends no token and no backend call

Each server keeps at most 10000 records, and the oldest is evicted when a new one arrives. Delivery runs as NeonFlux
under the server automation policy, and DEFCON 1 pauses it. Eligible queued or retried records targeting the same log
channel coalesce over a 1.5-second window into multi-embed posts of up to 10 embeds and 5,800 characters. If Fluxer
answers `400 invalidFormBody` for a batch, every
record in that batch disables batching and retries immediately as a single-embed post. Disabling keeps records, and
re-enabling can deliver the backlog. A post that waits while logs or its category or event route are off, or while
DEFCON 1 pauses delivery, costs no requests until they are turned back on or DEFCON is set to 2 or 3, and it is dropped
if its record expires first. A send with an unknown result is never repeated. Use `!logs delivery reconcile` to recheck
it, verifying each batched record against its assigned embed slot independently. A send that a rate limit or another
retryable failure stopped before it ran is known to be unsent, so it is tried again after Fluxer's `Retry-After` wait
(or a minute by default), up to three tries in all. A post whose send never returned a message has nothing to recheck.
The reply says to look in the log channel, and
once its window has passed `!logs metadata forget <record> confirm` removes the record, which no retention removes.
Metadata settings change only in a server channel, and a change sent in a DM says so. When Fluxer answers that a log
channel no longer exists, each post for it fails without being sent and is not tried again. `!logs events show` says so
for the record, `!logs metadata status` and `!logs metadata categories` name the channel and the [recovery
inbox](#recovery-inbox) counts the failed posts, so route the category or event to another channel. When NeonFlux lacks a
permission in a log channel, all posts for it wait and the recovery inbox names the channel. One check follows after 1, 5 and
15 minutes and then every 30 minutes, whatever the number of posts, and they go out once it succeeds or when logs or a route are
turned on again. Bot Health reports it once. When the channel could not be read for another reason, such as a timeout, a rate
limit or a Fluxer server error, its posts wait 1, 2 and then 5 minutes between checks. Logs are append-only and settled records expire after 30 days. A record that holds message text, earlier text
or attachments also expires after 30 days while its post is not confirmed, so member text is never kept longer. While logs are off, the bot sends no gateway
events for a minute after the backend answers that they are off, or until a logs change in chat, on the dashboard or by a
restore

## Security alerts and invites

Security alerts tell staff about changes that often come before a raid or a takeover. Every alert starts off. NeonFlux only reports, unless staff turn on an alert's action as described below. Alerts are records in the metadata log's `security` category, so they need metadata logs on and the category, or one of its events, routed to a channel, as `!setup alerts` explains. Invite logs show invite codes, which let anyone join, so route the category to a channel only staff can read

| Alert | Event type | What it reports |
| --- | --- | --- |
| `invites` | `invite-create`, `invite-delete`, `invite-used` | Each invite created or deleted, with its code, channel and creator, plus staff-only invite-use attribution when a non-bot join unambiguously increments one invite's use count by 1 (behind a 15-second cooldown and automatically paused during join bursts of 4+ joins in 15 seconds). An invite that never expires or has unlimited uses is flagged with `never-expires` or `unlimited-uses` |
| `bots` | `bot-join` | A bot that joins and is not marked expected |
| `webhooks` | `webhook-change` | A webhook that is created or changed and is not marked expected, with who did it |
| `privileges` | `privilege-change` | A role created or changed to hold Administrator, Manage community, Manage roles, Manage channels, Manage webhooks, Ban members, Kick members or Time out members, or a member given a role with one of them. Both are read from the audit entry alone, which lists a role's permissions or a member's roles before and after. The record names the gained permissions and who made the change |
| `impersonation` | `impersonation` | A member whose username, global display name or server nickname looks like the owner's username or display name or a staff member's username, display name or nickname |

| Task | Command |
| --- | --- |
| Show which alerts and actions are on and how many bots and webhooks are expected | `!alerts status` |
| List the expected bots and webhooks, ten at a time | `!alerts expected [next]` |
| Turn an alert or all of them on or off | `!alerts on\|off invites\|bots\|webhooks\|privileges\|impersonation\|all` |
| Mark bots or webhooks as expected, or stop. Several IDs or mentions, apart or split by commas, change at once, and a webhook's name works too | `!alerts expect\|unexpect bot <ID>...\|webhook <name>\|<ID>...` |
| Turn an alert's action on or off | `!alerts action bots\|webhooks\|privileges on\|off` |
| List the server's invites with their codes, newest first | `!invites list [next]` |
| Revoke an invite | `!invites revoke <code>` |

All commands need the server owner, an Administrator or Manage community. Turning an action on needs the server owner or an Administrator, since the action spends NeonFlux's own permissions. The reply says when NeonFlux lacks the action's permission, and while the action and its alert are on, `!setup`, `!health` and the dashboard's permission check name it too. The dashboard's [Security alerts section](WEB.md#alerts) changes the same settings

Every action starts off and runs only while its alert is on, at every DEFCON level. It runs only once its alert is on record, so nothing acts while metadata logs are off. Any alerts manager can turn an action off, also at DEFCON 1

| Action | `!alerts action` | What NeonFlux does |
| --- | --- | --- |
| Kick unexpected bots | `bots` | Kicks a bot that joins and is not marked expected, once a fresh read shows a bot account that is not NeonFlux or the owner. It needs Kick members and a higher role than the bot, also when the bot holds Administrator |
| Delete unexpected webhooks | `webhooks` | Deletes a newly created webhook that is not marked expected, unless the server owner, NeonFlux or an expected bot created it. It needs Manage webhooks. A changed webhook is only reported |
| Remove gained permissions | `privileges` | Removes from a role the permissions its audit entry added that the alert names and the role still holds, unless the server owner, NeonFlux or an expected bot made the change. It needs Manage roles and a higher role than that role. A member given a role is only reported, since NeonFlux removes only roles it granted |

A webhook or role change whose audit entry names no actor is only reported. NeonFlux tries each action once, after its alert, and a short `alert-action` record names the action and its outcome. The outcome is `succeeded`, `failed` when NeonFlux lacked the permission or the rank, the request was never sent or Fluxer refused it, or `uncertain` otherwise, such as when Fluxer did not answer within five seconds or NeonFlux stopped before it learned the result. NeonFlux never repeats an uncertain action, so the server should be checked by hand. An event Fluxer delivers twice acts once

Webhook and privilege alerts come from new audit log entries, which name the webhook or role and the member who made the change, so they need View activity log. The actor is taken only from the entry that describes the change and is never guessed. A member role change counts when the entry lists the member's roles before and after, which a live test showed for both forms Fluxer records: A role update when one role is added or removed, and a member update when the whole list is set. A bot join comes from the join itself, so its alert names no actor. Route the audit action `audit-entry:28` to see who added a bot. Invite lists and the staff names impersonation compares need Manage community

Impersonation compares names after folding accents, case, lookalike digits, Latin small capitals and letters from other scripts, such as `0` for `o` or a Cyrillic `а`, then keeping only letters and digits. The letter pairs `rn` and `vv` fold to `m` and `w`. Names that then match, or differ by one edit from five characters on and by two from ten on, raise one alert per member and name. An edit adds, removes or changes a character or swaps two neighboring characters. The shorter folded name sets these limits, and names shorter than three characters never match. A folded name of at least five characters also matches a whole part of the other name separated by spaces, punctuation or symbols. Staff means the owner and every member of each role holding Administrator, Manage community, Ban members, Kick members or Time out members. NeonFlux reads them at most every ten minutes, up to 2,000 role members in one read, so a larger staff is read over the next refreshes, highest roles first

`!invites list` starts each line with the invite's code, then its channel, creator, uses, maximum uses, expiry and flags. `!invites revoke` takes the code exactly as the list shows it, since codes differ by case, reads the current invites and deletes that one. Members who joined with it stay. A code grants access to the server, and invite logs and the dashboard's invite list show codes as well, so only staff should read them

Every alert becomes its own record, and Fluxer's rate limits pace their delivery. `!alerts expected` and a webhook named in `!alerts expect` read the server's webhooks fresh, which needs Manage webhooks. A webhook NeonFlux cannot read shows its ID, which `!alerts unexpect webhook` takes. The alert settings are read once when a server starts and kept in memory, so with every alert off an event costs no backend call. Up to 8,192 bots and 8,192 webhooks can be marked expected, the most one stored list holds

## Temporary voice rooms

A member who joins a generator voice channel gets a room of their own, and NeonFlux moves them into it after three seconds. Fluxer's app ignores a move while it still connects to the first channel. Some apps lose the move even later and drop out of voice about five seconds after it. Nobody outside voice can be moved, so whoever leaves voice within ten seconds of a move and stays away for two seconds gets a link to their room in the generator's chat. Every new join of the generator is moved again. Staff create and configure generators with `!voice generator`, and room owners manage their room with the other `!voice` commands, the [controls card](#room-controls-card) in the room's chat or their [website page](WEB.md#voice-rooms). The dashboard's Temporary voice section configures the same generator settings

```text
!voice generator add "Join to create" <category-ID>
!voice generator set #generator template "{owner}'s room"
!voice generator set #generator limit 5
!voice rename Study hall
```

| Command                                                        | Who                | Behavior                                                                                             |
| -------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `!voice generator add "name" [category-ID\|none]`              | Staff              | Create a generator voice channel in the category, which also receives its rooms                      |
| `!voice generator attach #voice [category-ID\|none]`           | Staff              | Register an existing voice channel as a generator (also accepted by `add #voice`)                    |
| `!voice generator list`                                        | Staff              | Show each generator's settings and the live room count                                               |
| `!voice generator set #generator name "name"`                  | Staff              | Rename the generator channel                                                                         |
| `!voice generator set #generator category <category-ID\|none>` | Staff              | Choose where new rooms are created, or none for top-level rooms                                      |
| `!voice generator set #generator template "text"`              | Staff              | Name new rooms. `{owner}` becomes the owner's name as the server shows it                            |
| `!voice generator set #generator limit <1-99\|none>`           | Staff              | Set the default member limit of new rooms                                                            |
| `!voice generator set #generator region <region-ID\|auto>`     | Staff              | Give new rooms a fixed voice region, or use Fluxer's automatic routing                               |
| `!voice generator remove #generator`                           | Staff              | Stop using the channel as a generator. The channel stays                                             |
| `!voice generator set #generator panel on\|off`                | Staff              | Choose whether new rooms get a controls card. It starts on                                           |
| `!voice rename <name>`                                         | Owner, staff       | Rename the room                                                                                      |
| `!voice lock`, `!voice unlock`                                 | Owner, staff       | Stop new members joining, or let them join again                                                     |
| `!voice region <region-ID\|auto>`                              | Owner, staff       | Give the room a fixed voice region, or use Fluxer's automatic routing                                |
| `!voice panel`                                                 | Owner, staff       | Post the room's controls card again and remove the old one                                           |
| `!voice hide`, `!voice show`                                   | Owner, staff       | Hide the room from everyone without explicit access, or show it again                                |
| `!voice allow @member`, `!voice block @member`                 | Owner, staff       | Let a member see and join the room, or stop them from doing so                                       |
| `!voice limit <0-99>`                                          | Owner, staff       | Set the member limit, with 0 for no limit                                                            |
| `!voice claim`                                                 | Member in the room | Take over the room the member is in when its owner is not in it, unless the member owns another room. The server owner, Administrators and members with Manage roles in the server can at any time |
| `!voice transfer @member`                                      | Owner, staff       | Give the room to a member who is in it, is not a bot and owns no other room                          |

Room commands act on the room the member owns. Put `#room` after the verb, such as `!voice limit #room 5`, to choose another room. Staff means the server owner, an Administrator or a member with a moderation staff role and Manage channels, the same rule as `!mod slowmode`. Generator commands are staff commands, and room commands are member commands that DEFCON 2 pauses

- A member owns at most one room. Joining a generator again moves them back to their room
- Fluxer does not let bots move the server owner or members ranked at or above the bot, and refuses a move into an occupied room whose members all use peer-to-peer voice. Their room is still created, and NeonFlux posts a link to it in the generator's text chat so they can join it directly
- A server has at most 10 generators and 50 live rooms. At the room limit NeonFlux creates no room and posts a notice in the generator's text chat. The same member gets the same notice at most once in five minutes
- Names and templates have 1 to 100 characters. Templates support only the `{owner}` placeholder
- Hiding keeps access for the owner and NeonFlux. The owner and NeonFlux cannot be blocked, and blocking does not disconnect a member who is already inside
- Locking denies Connect to everyone in one change of the room's permissions. The owner, NeonFlux, members inside when it locks and members allowed with `!voice allow` can still join, and a blocked member stays out. A role that has its own Connect allow on the room, such as one inherited from its category, also keeps it. Lock and hide are separate, so `!voice show` leaves a lock on and `!voice unlock` leaves a room hidden. Unlocking removes only the access the lock gave members inside, and keeps allow, block and any grant that was there before. A room whose permissions allowed Connect to everyone gets that allow back on unlock, and `!voice show` does the same for View channel. `!voice lock` waits for Fluxer's list of who is in voice, like `!voice claim`
- A timed-out or jailed member cannot change a room through the card or the website, as they cannot send the command, and a bot cannot claim one
- A room change NeonFlux cannot confirm says so and is never repeated by itself, so the member checks the room first
- Fluxer checks a region ID when it is set, and NeonFlux names a refusal. The check on `!voice region` before that is the same as for a generator's region
- `!voice claim` and `!voice transfer` read who is in the room from the voice activity NeonFlux tracks. Until Fluxer has sent its list of who is in voice, after a restart or a new connection, both ask the member to try again in a minute. A new owner of a hidden room gets the same access hiding gives the owner, and the old owner keeps theirs. A room keeps its name, even one made from `{owner}`. Group rooms from `!lfg` can be claimed and handed over too. A failing Fluxer voice server can report a member as gone, so a claim could then take a room whose owner is still in it
- Room settings of a generator apply to rooms created after the change

| NeonFlux permission                                       | Used for                                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| View channel and Connect to voice where rooms are created | Seeing rooms and their voice activity, since Fluxer delivers voice events only for visible channels |
| Manage channels                                           | Creating generators and rooms, renaming, member limits, lock, unlock and deleting empty rooms       |
| Move members                                              | Moving members into their rooms                                                                     |
| Manage roles                                              | Hide, show, lock, unlock, allow and block                                                           |
| Set voice region                                          | Fixed regions, which Fluxer applies with an edit right after the room is created                    |
| Send messages in generators                               | Room limit notices                                                                                  |
| Send messages, Add reactions and Manage messages in rooms | The room controls card and removing the reaction a member used on it                                |

### Room controls card

Each new room, group rooms included, gets a card in its own chat unless its generator's `panel` setting is off. `!voice panel` posts it again. The card links the room's [website page](WEB.md#voice-rooms) when the bot knows the website

| Reaction | Does | Who |
| --- | --- | --- |
| 🔒 | Locks the room, or unlocks a locked one | Owner, staff |
| 🙈 | Hides the room, or shows a hidden one | Owner, staff |
| 🔼 | Raises the member limit by one, up to 99. A room with no limit keeps none | Owner, staff |
| 🔽 | Lowers the member limit by one, down to 1. A room with no limit starts at the members inside | Owner, staff |
| 👑 | Claims the room once its owner left | A member in that room, or at any time the server owner, an Administrator or a member with Manage roles in the server |

A reaction follows the rule of the command it stands for, DEFCON included. NeonFlux removes the member's reaction either way, and a refused reaction is explained with a note under the card that goes after 15 seconds. Jailed members get none. Removing a limit stays with `!voice limit 0` and the website. A reaction whose native change cannot be confirmed is not repeated, so the member reacts again after checking the room

A reaction on any other message costs no read, since the bot finds cards in memory. After a restart the cards load with the rooms on the server's first voice event, so a reaction before that event does nothing and the member's reaction stays until they try again. Posting the card, the bot's own reactions on it and removing a reaction in a voice room's chat, the bulk permission edit of a lock and Fluxer's refusal of an unknown region have been proven against the real service. A member's own reaction and a room created by joining a generator have not

### Room deletion

NeonFlux deletes only rooms it created and recorded. Generators and all other channels are never deleted automatically. A room is deleted after it has been empty for 45 seconds, which covers a member whose join Fluxer has not reported yet. Right before deleting, NeonFlux reads the room again and checks that it is still empty. When that read or the delete fails, NeonFlux tries again while the room stays empty, first after 90 seconds and then with waits that double up to an hour. Deleting a room or generator channel by hand removes its record

After a restart, a new connection for the server or a server outage, NeonFlux deletes nothing until Fluxer has sent a
fresh list of who is in voice, so an empty room can last a little longer. Rooms and owners are stored in the backend, so
a restart keeps room ownership. A server without voice activity makes no backend calls, not even at startup

These risks remain:

- If a Fluxer voice server fails, its voice list can report an occupied room as empty, and NeonFlux could delete that room
- A member who joins in the last moment before a delete is disconnected. They can join the generator again to get a new room
- Deleting a room also deletes its text chat and disconnects anyone still inside

## Looking for group

Members post a group for an activity, others join it, and once the group is full NeonFlux gives it a [temporary voice room](#temporary-voice-rooms) that only the group can see. Each group has one card in the group channel that NeonFlux keeps up to date. The feature starts off. Managers turn it on and choose the group channel and the voice generator whose category, member limit and region group rooms use

```text
!lfg config channel #looking-for-group
!lfg config generator #join-to-create
!lfg config on
!lfg Deep Rock 4 in 30m bring mics
!lfg join 1
```

| Command                                                                       | Who            | Behavior                                                                                                                                                                   |
| ----------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!lfg <activity> <size> [in <time>] [note]`                                   | Members        | Post a group. The size counts the host, from 2 to the server's largest size. A time such as `in 30m`, `in 2h` or `in 1d`, up to 7 days, shows when the host plans to start |
| `!lfg join <group>`, `!lfg leave <group>`                                     | Members        | Join or leave a group (members can also add or remove ✅ on the group card, and one added while the bot was away counts once it is back, where it has Manage messages). The host cancels instead of leaving                                                           |
| `!lfg start <group>`                                                          | Host, managers | Start a group before it is full or before its start time. Any member can start a full group whose room is due                                                              |
| `!lfg cancel <group>`                                                         | Host, managers | Cancel a group                                                                                                                                                             |
| `!lfg list [next]`                                                            | Members        | Show the open groups, 10 at a time                                                                                                                                         |
| `!lfg config`                                                                 | Managers       | Show the settings                                                                                                                                                          |
| `!lfg config on\|off`                                                         | Managers       | Turn the feature on or off                                                                                                                                                 |
| `!lfg config channel #channel`, `!lfg config generator #generator\|none`      | Managers       | Choose the group channel and the voice generator                                                                                                                           |
| `!lfg config expiry <10-1440>`, `size <2-25>`, `hosting <1-5>`, `open <1-50>` | Managers       | Minutes a group stays open, the largest group size, open groups per host and open groups per server                                                                        |

Managers are the server owner and members with Administrator or Manage community, read fresh from Fluxer. Member commands pause at DEFCON 2 like other member commands. Activities have 1 to 50 characters and notes up to 200, each on one line. The activity runs up to the first number, so only a name that holds a number needs quotes, as in `!lfg "Portal 2" 2`

| Setting                               | Default | Range      |
| ------------------------------------- | ------- | ---------- |
| Minutes a group stays open            | 60      | 10 to 1440 |
| Largest group size, counting the host | 10      | 2 to 25    |
| Open groups one member hosts          | 1       | 1 to 5     |
| Open groups per server                | 20      | 1 to 50    |

- A group with a start time stays open that many minutes after it, otherwise after it was posted. When its time runs out, NeonFlux closes it and marks its card. Expiry runs through the work dispatcher, so open groups cost no backend calls until one is due
- Posting and joining by command need what ✅ on a card needs: View channel and Read message history in the group channel, no timeout, jail or quarantine, DEFCON 3 and, with a rules panel, accepted rules. A ✅ that does not count is taken back, and a note under the card says why for 15 seconds. A server shows at most five such notes at once, and a reaction made while the bot was away gets none
- A full group with a start time stays open and its card says that it is full. The bot opens its room five minutes before the time through the work dispatcher, on behalf of the host, and tries again every five minutes when that failed. A place given back before then opens the group again
- When a full group gets no room, for example without a voice generator, its card names the reason and `!lfg start <group>` tries again
- A member who leaves the server is taken out of their groups, and a group whose host leaves closes. Without an open group a leave costs no request
- When someone clears the reactions of an open group's card, the bot puts its ✅ back
- When the last free place is taken in a group without a start time, or with one at most five minutes away, the group starts on its own. NeonFlux creates a voice room named after the activity
  in the generator's category and with its region. The room holds the generator's member limit, or the whole group when
  that is larger, and NeonFlux gives NeonFlux and every member View channel and Connect to voice like `!voice allow`,
  hides the room from everyone else, including roles and members its category lets in, and mentions the members once
  in the group channel. The card then links the room
- The room is the host's temporary voice room, so the host controls it with the `!voice` room commands, such as
  `!voice show` to open it to everyone. A host who already owns a room keeps it, and NeonFlux gives the group access to
  that room instead, changing only each member's View channel and Connect on the room's current permissions, so existing
  denies stay
- A group room waits 10 minutes for its first member, since the group is called in by a mention rather than moved in. One that opened before the start time waits up to five minutes longer. After that it follows the [room deletion](#room-deletion) rules, so it is deleted once it has been empty for 45 seconds. A restart in those first 10 minutes shortens the wait to 45 seconds
- If the answer to a start is lost, NeonFlux does not send it again. The host is told when the group may not have
  started, and to check `!lfg list` and start it again if it is still open
- Turning the feature off pauses posting, joining and starting. Leaving, cancelling and expiry continue
- Choosing a generator checks that it exists. If it is removed later, groups cannot start until a manager chooses another one. A group room counts toward the server's limit of 50 temporary voice rooms
- Cards follow the server's reply style, and go out as text in a channel where NeonFlux lacks Embed links
- If NeonFlux cannot post a card, the group is cancelled and the reply names the fix. Cards and room access that NeonFlux cannot change are left as they are, and the reply names the fix for room access

| NeonFlux permission                                 | Used for                          |
| --------------------------------------------------- | --------------------------------- |
| View channel and Send messages in the group channel | Cards and the call to the room    |
| Manage channels                                     | Creating group rooms              |
| Manage roles                                        | Limiting group rooms to the group |
| Add reactions                                       | ✅ on the cards                    |
| Manage messages                                     | Taking back a ✅ that does not count |

## Sticky messages, dashboard link and member list order

These commands work for the server owner and members with Administrator or Manage community, read fresh from Fluxer like `!prefix`. DEFCON 2 treats them as staff commands. The dashboard has a section for each with the same settings, and chat and dashboard changes reach the dashboard's settings history

### Sticky messages

A sticky message keeps one bot message at the bottom of a channel. After members post, NeonFlux sends the text again and deletes the copy it sent before

| Command                               | Behavior                                                                         |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| `!sticky add #channel <text>`         | Add a sticky, or replace its text, and post it at once                           |
| `!sticky interval #channel <10-3600>` | Set the shortest time in seconds between reposts, 30 by default                  |
| `!sticky remove #channel`             | Stop the sticky and delete its last copy. Also works once the channel is deleted |
| `!sticky list`                        | Show the stickies with their intervals                                           |
| `!sticky help`                        | Show syntax                                                                      |

- A server has at most five sticky channels. The channel must be a text or announcement channel where NeonFlux has View channel and Send messages. Text has 1 to 2000 characters, and mentions in it notify no one
- A member message reposts the sticky at once when its interval has passed since the last repost. Later messages within the interval lead to one more repost when the interval ends, so a busy channel gets at most one repost per interval. A sticky that still is the channel's newest message with its current text stays where it is, also when it is saved again. What NeonFlux posts there itself, such as a role panel, moves the sticky below it once the interval has passed. Messages from other bots and webhooks, and messages in the channel's threads, cause no repost
- NeonFlux deletes only copies it posted. A copy already deleted by someone else counts as deleted
- When Fluxer refuses a repost because NeonFlux lacks a permission, or says the channel does not exist, which is also its answer for a hidden one, the sticky stops. One note in the server says so, and `!sticky list`, the dashboard and the recovery inbox show the reason. Saving it again starts it
- A copy NeonFlux could not delete, for example after a temporary access refusal or network failure, is kept in memory
  and deleted again before the channel's next repost and when the sticky is removed, until Fluxer deletes it or says it
  is gone. A channel keeps at most the ten newest such copies, and a restart forgets them. If a copy is still there when
  the sticky is removed, `!sticky remove` says so, and the message can be deleted by hand
- A send that fails may still leave a copy NeonFlux never learned of. Before the next repost, or when the sticky is
  removed, NeonFlux looks for its own copies of the sticky text among the channel's 50 newest messages and deletes them.
  An older copy, or one left before a restart, stays until someone deletes it
- A repost costs one send, one delete and one backend call, and the bill guard pauses reposts like other optional work

### Dashboard link in the server sidebar

Fluxer link channels open an external address from the server sidebar. NeonFlux can keep one that opens the server's own dashboard page, `<website>` in single mode or `<website>/servers/<server ID>` in multi mode, where `<website>` is `NEONFLUX_WEBSITE_URL`

| Command                               | Behavior                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `!sidebar`                            | Show the link channel and the address it opens                                                                  |
| `!sidebar add ["name"] [category-ID]` | Create the link channel, named `NeonFlux dashboard` unless a name is given, at the top level or in the category |
| `!sidebar set "name"`                 | Rename the link and point it at the current website address                                                     |
| `!sidebar remove`                     | Delete the link channel                                                                                         |
| `!sidebar help`                       | Show syntax                                                                                                     |

- Creating or changing the link needs `NEONFLUX_WEBSITE_URL` in the Convex deployment and Manage channels for NeonFlux
- If the backend cannot record a new link, NeonFlux deletes the channel it just created
- Removal deletes the recorded channel only while it is still a link channel of the server. If someone deleted it by hand, `!sidebar` says so, and `!sidebar remove` clears the record
- A dashboard rename or removal that a chat change overtook ends as a conflict without touching the channel. A chat
  change that lands while the bot is applying a request can still end it as a conflict after the channel changed
- The link is an ordinary channel, so everyone who can see it can open the address. The dashboard still checks each person's sign-in and permissions

### Member list order

Fluxer shows members grouped under their roles that are set to display separately, ordered by a display position kept apart from the role hierarchy. Changing it never changes permissions

| Command                             | Behavior                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| `!memberlist`                       | Show the roles shown separately, in member list order, top first                  |
| `!memberlist set @role @role...`    | Set the whole order, top first, naming each of those roles once                   |
| `!memberlist move @role <position>` | Move one role, where 1 is the top                                                 |
| `!memberlist reset`                 | Clear every display position, so the member list follows the role hierarchy again |
| `!memberlist help`                  | Show syntax                                                                       |

- Changing the order also needs Manage roles or Administrator, and NeonFlux needs Manage roles
- Fluxer lets NeonFlux move only roles below its own top role, and NeonFlux moves only roles below the member's top role too, unless that member owns the server. Roles that cannot move keep their display position, and NeonFlux places the others around them. When there is no room between two roles that cannot move, NeonFlux refuses and names them. Reset the order first, or change those roles in Fluxer
- Only roles whose place changes get a new display position, and roles already in order keep theirs
- Reset clears the positions of all roles, including roles above the member's top role, so it needs the server owner or an Administrator
- The order is applied in Fluxer first and then recorded for the settings history. If the record fails, the reply says so and the new order stays. Fluxer applies an order role by role, so an interrupted change can leave part of it applied. Check `!memberlist` and set it again

## Link previews

Link previews answer links to posts on X, TikTok, Instagram, Reddit and Bluesky that show nothing in Fluxer with the same post on a preview host. They are off by default. The server owner and members with Administrator or Manage community change them, and DEFCON 2 treats `!previews` as a staff command. A server's own custom command named `previews` answers instead while it and the custom command module are on, and `links` is free for one

| Command                                                                     | Behavior                                                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `!previews`                                                                 | Show whether they are on, the host of each platform and the ignored channels                                              |
| `!previews on\|off`                                                         | Turn them on or off                                                                                                       |
| `!previews host x\|tiktok\|instagram\|reddit\|bluesky <host>\|default\|off` | Choose a platform's preview host, go back to NeonFlux's default or leave the platform's links alone                       |
| `!previews ignore <#channels...>\|none`                                     | Replace the ignored channels, up to 500, whose threads are ignored too. A category is refused, since it holds no messages |

| Platform | Links | Default host |
| --- | --- | --- |
| X | `x.com` and `twitter.com` posts | `fxtwitter.com` |
| TikTok | Videos, photos and the short `vm.tiktok.com`, `vt.tiktok.com` and `/t/` links | `tnktok.com` |
| Instagram | Posts and reels | `kkinstagram.com` |
| Reddit | Posts, comments, share links and `redd.it` | `rxddit.com` |
| Bluesky | Posts | `fxbsky.app` |

The hosts are free services outside NeonFlux, which come and go. A server stores only the hosts it chose itself, so the others follow the defaults of a later release. Whether each default works at a given time is not checked. An answer drops the tracking parameters of the original link

The bot waits 5 seconds, then reads the message once more. A preview counts as useful when it has a picture, a video or a text and its title is not the platform's sign-in or start page. A link with a useful preview gets no answer. **Not tested live:** Which of these links Fluxer previews by itself, and whether it shows the previews of the default hosts, was only simulated

- Links in code, in spoilers and in angle brackets are left alone, and so are profiles and searches
- One answer per message, with at most three links. Edits are never answered
- The answer notifies nobody. It goes only where the member and the bot may both show previews, so a member without Embed links gets none through the bot
- With Manage messages the bot hides the original's previews, but only when the message has no other link, since hiding takes all of them
- Deleting a message deletes its answer. The bot remembers the last 2,000 answers of a server in memory, so a restart ends this for older messages
- Messages automod acted on, commands, messages of bots and webhooks, and members in jail get no answer

A server gets 20 answers at once and then 30 a minute. The settings are read once at the first such link after a start and kept in memory, so messages cost no backend call. An answer costs two Fluxer requests, and hiding a preview a third

## YouTube upload alerts

NeonFlux posts the new uploads of up to 10 YouTube channels per server. It learns about uploads only from YouTube's own push notifications, which arrive through YouTube's public WebSub hub, and uses no YouTube API key. Those notifications look the same for every kind of upload, so livestreams, premieres and Shorts arrive as ordinary new videos. Nothing in them tells a planned stream or premiere from an upload, so one can be announced before it starts. Alerts still come only from push notifications, so an upload YouTube sends no notification for is not posted. NeonFlux reads a channel's public feed once when the channel is added, to learn its name and a recent video for `!youtube test`, and never polls the feed or reads YouTube's pages

The commands work for the server owner and members with Administrator or Manage community, read fresh from Fluxer like `!prefix`. DEFCON 2 treats them as staff commands. The dashboard's [YouTube alerts](WEB.md#youtube) section has the same settings, and chat and dashboard changes reach the dashboard's settings history

| Command                              | Behavior                                                                                                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!youtube add <channel-ID> #channel` | Follow a YouTube channel and post its new uploads in a text, announcement or forum channel. For a channel the server already follows, which can also be given by name, move its alerts to that channel and turn them back on |
| `!youtube add <name> #channel @role` | The same, and each alert mentions that role. `none` instead of a role stops it                                                                                                                                               |
| `!youtube remove <name>`             | Stop following the channel                                                                                                                                                                                                   |
| `!youtube status`                    | Show each followed channel on one line with where its alerts go and whether they are on, and one hint for turning alerts that are off back on. `!youtube` alone does the same                                                |
| `!youtube status <name>`             | Show one channel: Where its alerts go and the fix when they are off, its last notification, its last post, its newest video and any trouble reaching YouTube                                                                 |
| `!youtube test <name>`               | Post a test alert for the channel in its alert channel now, built from the newest video its feed or a notification named, with a line that says it is a test. Without one it posts a placeholder that links the channel      |
| `!youtube help`                      | Show syntax                                                                                                                                                                                                                  |

- A channel ID starts with `UC` and has 24 characters. On YouTube, open the channel, select the more link in its description, then Share channel and Copy channel ID. A link that contains `/channel/UC…` works too. An `@handle` or a custom channel address does not, because looking it up needs YouTube's API. When YouTube has no feed for an ID, NeonFlux reads it once more an hour later, and status and the recovery inbox say that YouTube knows no such channel until a read or a notification proves it
- `<name>` is the name YouTube gives a followed channel, in any case, or its channel ID or a link with it. NeonFlux learns the name from the channel's public feed when it is added, or from its first notification if that read fails. Until then the channel shows and takes its ID
- Adding a channel posts nothing for videos published before it was added, so only later uploads are announced. A video published more than seven days before its notification is never announced. The first alert can take a few minutes while YouTube confirms the subscription
- Each alert is one embed whose title links to the video's `watch?v=` page, with the video's thumbnail, the channel's name and YouTube named in the footer. Mentions in titles are broken up, so they notify no one. In a forum each alert becomes its own post, named after the video
- A follow may name one role that each alert mentions above its embed, never everyone. Adding the follow again without a role keeps it. A test alert mentions nobody. Fluxer notifies the role only when anyone may mention it or NeonFlux has Mention everyone in the channel, and the reply says when neither is so
- A video that changes, such as a new title, posts nothing again, and a deleted video changes nothing. Each server gets at most one alert per video
- NeonFlux needs View channel, Send messages and Embed links in the alert channel and reads them fresh before each alert. When the channel is deleted or hidden from NeonFlux, which Fluxer answers alike, or cannot hold alerts, or NeonFlux lacks those permissions, it turns that channel's alerts off and posts one note in the server's system channel, or else in the first text channel it can write in. The [recovery inbox](#recovery-inbox) shows it too. `!youtube add` with a working channel turns the alerts back on
- Alerts go through the [publisher](#drafts-templates-and-posts), so each is sent at most once. They wait while DEFCON is below 3, and an alert that could not be posted within a day is dropped. For an alert with an unknown outcome, `!publish reconcile <post-number>` checks it and `!publish resolve` records it. Both read the message from the alert channel itself, so an alert in a forum can only be recorded with `!publish resolve <post-number> failed`. Alerts cannot be edited or forgotten by hand, and NeonFlux forgets them 30 days after the video's notification
- Every server that follows a channel shares one subscription with YouTube. NeonFlux renews it before it ends and cancels it once no server follows the channel. A failed request to YouTube is tried again on its own, waiting longer after each failure, and `!youtube status <name>` and the recovery inbox show the latest error
- A test alert is sent directly and is not tracked. It needs the same permissions as an alert
- YouTube alerts need the hub address in the backend deployment's settings, described in [the backend guide](BACKEND.md#youtube-upload-alerts). Without it `!youtube add` answers that YouTube alerts are not available

## Twitch live alerts

NeonFlux posts live alerts for up to 10 Twitch streamers per server, only from Twitch's `stream.online` version 1 webhook notifications. No stream polling runs, and adding a streamer who is already live posts nothing until the next live stream starts

The commands have the same manager permissions and DEFCON staff rules as [YouTube upload alerts](#youtube-upload-alerts). The dashboard's [Twitch alerts](WEB.md#twitch) section changes the same settings

| Command | Behavior |
| --- | --- |
| `!twitch add <login-or-link> #channel` | Follow a streamer in a text, announcement or forum channel, or move and restart existing alerts |
| `!twitch add <login-or-link> #channel @role` | The same, and each alert mentions that role. `none` instead of a role stops it |
| `!twitch remove <name>` | Stop following a streamer |
| `!twitch status [name]` | Show all followed streamers, or one streamer's connection, latest stream, notification and post |
| `!twitch test <name>` | Post a labelled test, using the last known stream or a placeholder |
| `!twitch help` | Show syntax |

A login or `twitch.tv/<login>` link names a streamer. Status, remove and test also accept a followed streamer's display name. The backend resolves a login to the stable numeric broadcaster ID and keeps following that ID after a rename. Notifications refresh the login and display name. An unknown login shows its error in status and the recovery inbox, and needs a current login added instead

Each alert is one embed linking the streamer's Twitch channel, with the display name and Twitch in the footer. A best-effort read adds the title, game and thumbnail, with a two-second deadline and no retry. Mentions in titles are broken up. In a forum, each alert becomes its own post. A follow may name one role its alerts mention, as for [YouTube](#youtube-upload-alerts). A stream that drops and starts again is a new stream to Twitch, so it gets another alert

Delivery uses the same [publisher](#drafts-templates-and-posts) rules as YouTube: Fresh channel permissions, stopped alerts and a staff note for a missing channel or permission, a hold while DEFCON is below 3, at most one send per server and stream, no retry after an unknown outcome, a drop after two hours, since the stream may have ended by then, and 30-day retention. Unknown outcomes stay until resolved. Test alerts are direct and untracked

All servers share one Twitch subscription per broadcaster. The last unfollow deletes it, including when a removed server is purged. Failed Twitch requests retry with backoff. A revoked subscription shows Twitch's reason in status and recovery, and only a recoverable delivery or maintenance failure retries automatically. Missing credentials make adds unavailable, as described in [the backend guide](BACKEND.md#twitch-live-alerts)

## Free games

Server managers can run `!feed add epic DE #free-games`, and the same with `steam` and `gog`. Use `US` for the United States. A server follows a store for one country at a time, so the store's name is enough in `!feed status steam`, `!feed test epic` and `!feed remove steam`, and another country needs the first follow removed. The stores share the ten-source limit with social feeds, and a follow may name one role its posts mention

Active offers go out on activation. Each game card stays in its text or announcement channel for deadline and expiry edits. When a follow moves to another channel, offers that still run get a new card there and the earlier cards stay as they are. An edit that does not reach Fluxer is tried up to 8 times with doubling waits, and a deleted card gets no other one. A store answer without a single offer while posted offers still run counts as a failed read, so no card closes early. Steam trials and DLC require separate dashboard opt-ins. The [Free games guide](../projects/site/content/docs/nightly/features/free-games.md) covers regional limits

## Bluesky and X feeds

NeonFlux posts new posts from up to 10 followed accounts per server. Bluesky works through its public API with no key. X needs the bot operator's own paid key and has only been tested against a local copy of X's published API description, never against the real service

The commands work for the server owner and members with Administrator or Manage community, and DEFCON staff rules match [YouTube upload alerts](#youtube-upload-alerts). The dashboard's [Bluesky and X feeds](WEB.md#bluesky-and-x) section changes the same settings

| Command | Behavior |
| --- | --- |
| `!feed add bluesky <handle-or-link> #channel` | Follow a Bluesky account in a text, announcement or forum channel, or move and restart its posts |
| `!feed add x <username-or-link> #channel` | The same for an X account. Without an X key on the deployment it answers that X feeds are not available |
| `!feed add <service> <name> #channel @role` | The same, and each post mentions that role. `none` instead of a role stops it |
| `!feed remove <name>` | Stop following an account |
| `!feed status [name]` | Show all followed accounts, or one account's last check, latest post, last post sent and any problem |
| `!feed test <name>` | Post a labelled test, using the latest post NeonFlux holds or a placeholder. It reads nothing from the service |
| `!feed help` | Show syntax |

A name is a handle or a display name. When two accounts share one, the service goes first, such as `!feed remove x alice`. A Bluesky name without a dot means its `.bsky.social` handle. The backend looks a handle up once and then follows the stable account, so a renamed account keeps its place. A handle the service does not know shows its error in status and the recovery inbox, and adding it again tries again. A follow may name one role its posts mention, as for [YouTube](#youtube-upload-alerts)

Own posts and quote posts go out. Reposts, retweets, replies including replies to oneself, other authors' posts, pinned posts and broken answers do not. Neither do Bluesky posts labelled `porn`, `sexual`, `nudity` or `graphic-media`, on the post, in its own labels or on its account, posts hidden by moderation or accounts that asked not to be shown to logged-out viewers, or X posts marked `possibly_sensitive`

- The first successful read of an account records its newest post and posts only what was published since the account was followed, so the first post of an empty account goes out. A server gets only posts newer than its own follow, also when another server followed the account long before
- An empty answer never counts as no news and moves nothing. An unreadable answer waits longer each time, and a rate limit waits at least as long as the service asks. After three failures in a row the problem shows in status and the recovery inbox. Adding the account again reads it at once, unless the service named a time to wait for
- A change in the form of a service's answers shows at once in status and the recovery inbox, and stays until a read finds posts again
- After an outage at most the 5 newest posts of an account go out per check, oldest first, and a post more than a day old never does
- An account no server wants right now, because every follow is off or its server removed NeonFlux, is not read. When a follow comes back, nothing published in between is posted

Each post is one embed linking the post, with the author, an excerpt cut at a sentence when the text is long, the first image or video still, and the service in the footer. Mentions in the text are broken up. In a forum, each post becomes its own forum post

Delivery uses the same [publisher](#drafts-templates-and-posts) rules as YouTube: Fresh channel permissions, a stopped follow and a staff note for a missing channel or permission, a hold while DEFCON is below 3, at most one send per server and post, no retry after an unknown outcome and 30-day retention. Unknown outcomes appear in the recovery inbox and use `!publish reconcile` and `!publish resolve`

Bluesky accounts are checked every 5 minutes and X accounts every 30 minutes, later when a deployment follows many accounts. Polling waits while the [bill guard](BACKEND.md#bill-guard) pauses optional work. When a deployment has spent its monthly X reads, X accounts wait for the next month and status says so. Without an X key, status shows X accounts as off. The limits are described in [the backend guide](BACKEND.md#bluesky-and-x-feeds)

## Counter channels

NeonFlux can keep up to 5 channels per server named with a live count, such as `Members: 120`. A counter renames an existing channel, which may be a voice, text or announcement channel or a category. NeonFlux creates no channels for it

| Goal | Command |
| --- | --- |
| Keep a channel named with the server's member count | `!counter add members #channel "Members: {count}"` |
| Keep a channel named with how many members hold a role | `!counter add role @role #channel "Staff: {count}"` |
| Change a counter's name and turn it back on | `!counter set #channel "New name: {count}"` |
| Stop renaming a channel, which keeps its name | `!counter remove #channel` |
| List every counter and whether it is on | `!counter list` |
| Turn every counter on or off | `!counter module on\|off` |

These commands need the server owner, Administrator or Manage community, and the dashboard's Counter channels section has the same settings. Adding to a channel that has a counter replaces it. A name holds `{count}` and at most 100 characters, and the count shows plainly, with no separators

- `members` reads the member count Fluxer reports over the gateway, one request per check
- `role` counts all members with the role. With Manage roles, one request covers two or more distinct roles per check. Fluxer can return counts up to 30 seconds old. A missing count leaves the name alone, while a count of zero updates it
- A single role, a server without Manage roles or an unavailable role counts route uses one member search per distinct role. These searches share Fluxer's 40 member requests per server every 10 seconds with other member reads. While Fluxer builds its member index, a search leaves the name alone
- Fluxer exposes no boost count, and online counts are left out because the bot asks Fluxer not to send presence

NeonFlux checks each server's counters every 10 minutes, and once right after a change, and renames a channel only when the name would change. Fluxer's measured limit on renames is a bucket of 20 with a 0.5 second refill, with no per-channel limit in 14 renames over 24 seconds. Fluxer's edge also answers a plain `429` with `retry-after: 5` on any route while it is busy, and repeated requests during that escalate to a block of about 600 seconds. So the interval is chosen for the channel's noise and the audit log's volume rather than for that limit. Each server's checks start at its own offset, so servers do not rename at once. Counters load once when a server starts and after a change, the timer runs only while a counter is on and a check makes no backend call, so a server without counters costs nothing

A rename Fluxer refuses because NeonFlux lacks the permission, or because the channel is gone, turns that counter off, posts one note in the server and adds a recovery inbox entry. So does a deleted role that a counter counts, whose name keeps the last count until another counter replaces it. A rename whose outcome is unknown is not repeated blindly. `!counter list` shows it as not confirmed, and the next check reads the channel fresh and renames it only if the name still differs. A count or a channel that cannot be read skips that check. A role counter is refused at `!counter add` when Fluxer answers that NeonFlux holds no permission its member search takes, Manage community, Manage roles, Manage nicknames, Ban members, Kick members or Time out members, or asks for two-factor authentication. If that starts later, the counter stays on, its channel keeps its name, and `!counter list`, the dashboard and the recovery inbox say why until a read works again. A counter's own rename stays out of metadata logs when the name is the only change, the channel change by the rename NeonFlux just sent, once per rename, and the audit entry by the reason NeonFlux gives only for these renames. Fluxer sends that reason back, which a live rename showed. The rename also leaves the structure editor's read current and keeps what the bot remembers of channels and threads

Counters keep renaming while DEFCON holds other automation, since a rename posts nothing

The gateway member count, a role count from the member search, a rename by the running bot and its audit entry have been proven live against Fluxer. The shared role count request, a refused rename, an unknown outcome and a count Fluxer refuses have been run only against the SDK's test transport in NeonFlux

## Personal reminders

A member asks NeonFlux to send them a reminder later. It goes by DM, so it posts nothing in the server while the member's DMs are open. The feature is off until staff turn it on

| Goal | Command |
| --- | --- |
| Set a reminder | `!remind <duration> <text>`, such as `!remind 2h take out the bins` |
| List your reminders on this server, by DM | `!remind list [next]` |
| Cancel one | `!remind cancel <number>` |
| See whether reminders are on and the limit | `!remind settings` |
| Turn reminders on or off | `!remind module on\|off` |
| Set how many reminders each member keeps, from 1 to 25 | `!remind limit <number>` |

`module` and `limit` need the server owner, Administrator or Manage community, and the dashboard's Personal reminders section has the same settings. Those changes reach the [audit log](WEB.md#changes), and nothing else about a member's reminders appears to staff. Commands work in a server channel, and a DM gets one line saying so

A duration is written like other durations, such as 30m, 12h or 1d12h, from 1 minute to 1 year. Text holds up to 500 characters, stored as typed and sent with no ping. Each member's reminders have numbers of their own. A member keeps up to 25 reminders per server and a server up to 5,000, and uncertain and undelivered reminders count until they go. `!remind list` sends the list by DM, because the text is the member's own. When that DM cannot be sent the channel gets only a note

Delivery:

- A reminder goes out within the work dispatcher's delay of its time, which is a few seconds while the bot runs. One that comes due while the bot is down goes out once it is back
- A member who left is skipped and the reminder is deleted
- When Fluxer refuses the DM, NeonFlux posts one message in the channel the reminder was set in, naming the member with a mention that does not notify. It does so only when the channel still exists, it can post there and the [automod content rules](#automod) would let the text through for that member. Otherwise the reminder stays listed as undelivered
- A rate limit or a connection failure on the DM sends nothing, so nothing goes to the channel and the reminder is tried again a minute later. Only Fluxer's own refusal moves it to the channel
- A reminder is claimed before it is sent and is never sent twice. An unknown outcome stays listed as not confirmed
- While reminders are off or DEFCON is below 3, delivery waits and resumes after. While off, members cannot set new reminders and can still list and cancel theirs

Delivered and cancelled reminders are deleted. Uncertain and undelivered ones expire after 30 days, and so does a reminder held for 30 days past its time. See [your data](#your-data) for what `!mydata` shows and deletes

Delivery by DM, the list by DM and cancelling are proven against Fluxer. A refused DM's post in the channel has not been, only against the SDK's test transport

## Giveaways

A giveaway is one card in a text or announcement channel. Members enter by reacting with 🎉, and NeonFlux draws winners when its time ends. The card is an embed, or text in a channel where NeonFlux lacks Embed links, and goes through the [publisher](#drafts-templates-and-posts)

| Goal | Command |
| --- | --- |
| Start one | `!giveaway start <length> <winners> #channel <prize>`, such as `!giveaway start 1d 2 #events Game key` |
| Draw the winners now | `!giveaway end <number>` |
| Draw new winners, leaving out earlier ones | `!giveaway reroll <number> [count]` |
| Cancel a running giveaway | `!giveaway cancel <number>` |
| List them | `!giveaway list [next]` |
| Show one with its winners and any problem | `!giveaway show <number>` |
| See whether giveaways are on and the required role | `!giveaway settings` |
| Turn giveaways on or off | `!giveaway module on\|off` |
| Set the role a member needs to win | `!giveaway role @role\|none` |

Every form needs the server owner, Administrator or Manage community, and the dashboard's Giveaways section has the same settings and actions. Every setting change and every start, end, reroll and cancel reaches the [audit log](WEB.md#changes). NeonFlux needs View channel, Send messages, Add reactions and Read message history in the channel

A server runs up to 25 giveaways at once. Each has 1 to 20 winners and runs for 1 minute to 60 days, and its prize holds up to 256 characters on one line, checked against the [automod content rules](#automod). A running giveaway keeps the required role it started with, so a later change applies to new ones

Entries live on Fluxer as reactions, so NeonFlux stores no entry and a reaction costs no backend call. When someone clears the reactions of a running giveaway's card, the entries are gone, and NeonFlux puts its 🎉 back so members can enter again. At the draw NeonFlux:

- Reads up to 5,000 entries. Fluxer lists them by ascending account ID, so a larger giveaway counts the oldest accounts' entries, and the card and `!giveaway show` say so
- Leaves out bots, NeonFlux and earlier winners
- Shuffles the rest with Node's cryptographic random source
- Reads candidates fresh from Fluxer, in that order, and takes those who are still members and hold the required role, until it has enough winners or the entries run out. A candidate Fluxer does not answer for puts the whole draw off for a minute, so a failed read never costs anyone their entry

A draw is claimed in the backend and its winners are recorded once. NeonFlux then edits the card to name the winners with mentions that do not notify, replies to the card with one line that mentions the new winners, and tells each winner by DM what they won. A reply or DM that fails stops nothing, and `!giveaway show` names the winners it did not reach. `!giveaway end` and `reroll` answer at once and draw right after, since a large draw reads for some seconds, so the card and `!giveaway show` hold the result

A reroll reads the reactions again, leaves out earlier winners and adds its winners to the card as a further line. A giveaway records up to 50 winners. `cancel` edits the card and draws nothing

Unknown outcomes and problems:

- A card post with an unknown outcome is never repeated. The giveaway waits, and `!recovery` shows the `!publish reconcile` or `!publish resolve` step that settles it. Once settled as posted it goes on, and the draw comes due at once when its time has passed
- A card edit with an unknown outcome is never repeated. `!giveaway show` reads the card and clears the problem when the card shows the expected text
- A giveaway whose end passes before its card could go out, such as after failed tries or while DEFCON holds it, ends with a problem and posts nothing, since it had no entries to draw from
- A deleted card or channel ends the giveaway with a problem shown by `!giveaway show` and `!recovery`. A channel NeonFlux cannot post in ends it before its card goes out
- When NeonFlux cannot read the entries, the draw tries again every 10 minutes and says why
- When the required role was deleted, the draw waits, since nobody could hold it. `!giveaway end` then draws without the role. No giveaway starts while the role in the settings is deleted

A start is refused while giveaways are off or DEFCON is below 3, since a held card could post after its end and draw from no entries. While giveaways are off or DEFCON is below 3, draws of giveaways already running wait and resume after, and `end`, `reroll` and `show` say so. A cancel's edit waits only for DEFCON

An ended or cancelled giveaway expires after 90 days, with its winners and tracked post. See [your data](#your-data) for what `!mydata` deletes

The card, its entry emoji, a reaction read holding only NeonFlux's own reaction, a draw with no valid entry, a reroll and a cancel's card edit are proven against Fluxer. A winner, a winner's DM and the 5,000 limit have not been, only against the SDK's test transport

## Boards

A board reposts a message once enough members react to it with the board's emoji, such as a starboard for ⭐ or a clownboard for 🤡. A server can have up to 5 boards, each with its own emoji and channel, and they are one feature whichever emoji they use

| Goal | Command |
| --- | --- |
| Add a board, such as `!board add stars ⭐ #starboard` or `!board add clowns 🤡 #clownboard` | `!board add <name> <emoji> #channel [threshold]` |
| Change its emoji, channel or threshold, which also turns a stopped board back on | `!board set <name> emoji <emoji>`, `!board set <name> channel #channel` or `!board set <name> threshold <number>` |
| Let an author's own reaction count | `!board set <name> self on\|off` |
| Let messages of bots and webhooks onto the board | `!board set <name> bots on\|off` |
| Leave a channel out, or take it back in | `!board ignore add\|remove <name> #channel` |
| Remove a board. Its posts stay | `!board remove <name>` |
| List the boards, or show one | `!board list` or `!board show <name>` |
| Turn every board on or off | `!board module on\|off` |

These commands need the server owner, Administrator or Manage community, and the dashboard's Boards section has the same settings. The emoji is a Unicode emoji, stored without its optional emoji-style selector, or a custom emoji. The threshold is 1 to 100, 3 unless named. A board's channel is a text or announcement channel where NeonFlux has View channel, Send messages and Embed links

### What counts

- By default a member's own reaction does not count, and neither do messages of bots and webhooks. Reactions by bots never count
- A channel holding any board is left out, and so is each channel a board ignores. A thread counts as its parent
- A message stays off a board when someone who can read the board could not already read the message, including its history: Each role and each pair of roles is judged with everyone, Administrator roles never block, a member overwrite that opens the board to one member blocks unless everyone can read the source, and a member overwrite that hides the source from one member blocks too. NeonFlux's own member overwrite on a channel does not count, so a private board works for a private channel with the same readers. A channel whose overwrites Fluxer did not send never reposts. An adult channel never reposts to a board that is not adult, and a private thread or a ticket channel never reposts
- Read message history is read as the server has it, so on a server where no role holds it only Administrator roles count as reading a source
- NeonFlux judges this from its memory when a reaction arrives and again from fresh reads just before it posts. It judges a post that already stands only at the next reaction on its message, and removes the post then if its readers may no longer see the source. Permission changes alone recheck nothing

### Posts

A post is one embed with the author's name, the text cut to 2,000 characters, the first image, the reaction count and a link to the original. A spoiler image or one Fluxer marks as adult stays out. Mentions are broken up, so nothing pings. Text a [content rule](#automod) would catch for the author in the board's channel is left out with a note saying so, and the card still links to the original. NeonFlux stores no message text: The card's text exists only in the post and its [publisher](#drafts-templates-and-posts) record

Each board posts a message once. A post with an unknown outcome shows as uncertain in `!board show` and the recovery inbox, and NeonFlux never posts it again. `!publish reconcile <post>` settles it only once NeonFlux knows the message's ID. After a timeout that left no ID, `!publish resolve <post> sent <message-id>` or `!publish resolve <post> failed` does. The count changes at most once a minute, and only on a post that already exists. A message that falls below the threshold stays posted. Moving a board leaves its earlier posts where they are, with their last count

Deleting the source message, or its channel or thread, deletes its post, and so does `!mydata delete` by its author. These are best effort: A post NeonFlux may not delete stays, and a delete with an unknown outcome is listed in the recovery inbox and never sent again. One asked for while the post's own outcome is unknown runs once staff settle that outcome. A message its author deleted their data after is not reposted later. DEFCON below 3 and the module off hold new posts, which go out afterwards while their reactions still reach the threshold

A missing channel or permission stops the board, posts one note in the server and adds a recovery inbox entry. `!board set <name> channel #channel` turns it back on. While it is stopped, waiting posts are dropped and a later reaction queues them again

A reaction on an emoji no board uses costs nothing. A reaction on a board's emoji waits 5 seconds, so a burst costs one read of the message, and calls the backend only at the threshold. A message with a post waits a minute, then also reads the channels and roles fresh

A board keeps its record of the latest 1,000 posts. An older post stays on Fluxer, but its count, its removal and the once per message rule no longer apply to it. A record without a post ends after 30 days

Checked against Fluxer: The visibility check on real public, private and role-limited channels, and one card through the real publisher, with its mention broken up and no ping, its image and its link. A repost at a real threshold, which needs reactions from other members, a count update, a removal and the form a member's client sends a reaction in have not been proven against Fluxer, only against the SDK's test transport

## Server structure editor

The dashboard's [server structure](WEB.md#channels) section has no chat command. The bot answers its requests through the same dashboard worker as the permission check, with its own token and never the manager's sign-in:

- A read lists the categories and channels the manager can view, in Fluxer's order by position, with Manage channels for each, and the server's active threads in those channels. Private threads are listed only where the manager has Manage threads. It costs one read each of the server, its roles, the manager, the bot's member, the channel list and the active threads
- A save reads the server again for the manager and sends that read to the backend, which merges the draft with it and claims the save. Only a claimed save is written, so a save is never written twice. The bot renames channels one at a time and then sends every move in one reorder, after the sibling each move follows. A moved channel keeps its permission overwrites. Fluxer applies the moves in order and may refuse part of them, so after a refused reorder the bot reads the channels again and reports each move by where its channel is. A write that times out or returns an unusable answer is reported as having an unknown outcome and is not repeated. Writes stop 90 seconds after the claim
- The bot needs View channel and Manage channels in each channel it changes. A change in a channel where it lacks them is not sent, and its outcome names the fix
- After the bot starts or answers a read, the next channel created, changed, deleted or reordered in that server sends one request that tells every open editor of the server that its read is out of date. Starting counts because reads from before a restart may still be open. Further channel events send nothing until the next read

## Forum help desk

The help desk serves forum or media channels that a manager picks. Each new post gets a short greeting, its author or staff close it with `!solved`, staff post saved answers with `!answer` and open a ticket for the author with `!escalate`, and an author whose post got no reply gets one reminder. A thread budget guard warns staff before the server reaches Fluxer's limit of 1,000 active threads. The dashboard's Help desk section under Community has the same settings and the saved answers, and chat and dashboard changes reach the settings history

| Command                                                                             | Who                | Behavior                                                                                                   |
| ----------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `!helpdesk`                                                                         | Manager            | Show the settings and the server's active thread count                                                     |
| `!helpdesk forum add\|remove #forum`                                                | Manager            | Choose the forum or media channels the help desk serves, up to 10. `remove` also works for a deleted forum |
| `!helpdesk greeting "text"\|off`                                                    | Manager            | The greeting on each new post, 1 to 500 characters                                                         |
| `!helpdesk tag "name"`                                                              | Manager            | The forum tag `!solved` applies, `Solved` by default                                                       |
| `!helpdesk nudge <1-168>\|off`                                                      | Manager            | Hours without a reply before the author gets one reminder, 24 by default                                   |
| `!helpdesk guard #staff-channel\|off`                                               | Manager            | Warn staff in this channel near the thread limit                                                           |
| `!helpdesk archive on\|off`                                                         | Manager            | Give threads their channel's default auto-archive time                                                     |
| `!solved`                                                                           | Post author, staff | In a help post: Apply the solved tag and close the post                                                    |
| `!answer <name>`                                                                    | Staff              | Post a saved answer in this channel                                                                        |
| `!answer list [next]`, `!answer set <name> "title" "text"`, `!answer remove <name>` | Staff              | Manage up to 50 saved answers. The list shows 10 at a time                                                 |
| `!escalate <ticket-category>`                                                       | Ticket staff       | In a help post: Open a ticket for the post's author                                                        |

Managers are the server owner and members with Administrator or Manage community. Help desk staff also include members with Manage threads, read in the command's channel. `!solved` is a member command, and DEFCON 2 treats the other commands as staff commands

- NeonFlux needs View channel, Send messages in threads, Read message history and Manage threads in each help desk forum, and `!helpdesk forum add` names what is missing. When NeonFlux also holds Manage channels and the forum has room under Fluxer's 20-tag limit, adding a forum or changing the solved tag creates the missing solved tag automatically
- A greeting keeps its line breaks and needs no quotes. When the settings could not be read at the start, the next help desk command reads them again
- `!solved` needs a tag of the configured name in the post's forum, matched exactly or else without regard to case. Without one it names the fix: Add the tag in the forum's settings or choose another name. A post carries at most five tags, so a post that already has five keeps its first four beside the solved tag. NeonFlux replies first and then closes the post, because any message reopens a closed post, and a member reopens it the same way
- Only a post just created in a help desk forum is greeted and reminded, not a thread NeonFlux merely joins. While
  reminders are on, each new post costs one backend call, which the bill guard pauses like other optional work
- When a post's wait has passed, NeonFlux reads the post and its 50 newest messages. It reminds the author, mentioning only them, unless the post is closed, locked or deleted or someone other than the author and bots wrote there, which includes staff commands. Each post gets at most one reminder, even when sending fails, and posts of a forum removed from the help desk get none
- Saved answer names use lowercase letters, digits, `-` and `_`, and capitals are turned into small letters. Titles have 1 to 100 characters and text 1 to 2000. Mentions in answers notify no one
- `!escalate` creates the ticket through the same path as `!ticket submit`, in the category's channel setup and audience, with the post's author as the requester and no intake answers. A post whose ticket is still open is refused with that ticket's number. The staff member must hold a support role of that category or be the owner or an Administrator, tickets must be on and the author can have at most three open tickets. The post of a jailed author needs a category with private tickets. NeonFlux checks the author's membership again right before it creates the channel, and the ticket's introduction links back to the post. The reply in the post links the ticket and notifies only the author

### Thread budget guard

Fluxer allows 1,000 active threads per server, and forum posts are threads. While a warnings channel is set or auto-archive is on, NeonFlux reads the server's active threads once an hour. At 900 or more it warns the warnings channel, at most once a day. The count covers the threads NeonFlux can see

Fluxer stores a default auto-archive time on text, announcement, forum and media channels but does not apply it, so a new thread gets three days unless its creator chose another time. With `!helpdesk archive on`, each hourly pass gives up to 25 threads their channel's stored default, and passes run ten minutes apart while more remain. A changed thread starts its inactivity period again, pinned posts keep their time, channels without a stored default are left alone and NeonFlux needs Manage threads. The pass stops when Fluxer refuses an edit, and only a refusal for a missing permission is answered with Manage threads, which `!health` names

## Showcases and profiles

Members share what they made and describe themselves on the [website](WEB.md#showcases). Both start off, and the server owner and members with Manage community set them up in chat or in the dashboard

```text
!showcase channel #showcase
!showcase limit 3
!showcase on
!profile on
```

### Showcases

A member posts a showcase on the website with a title of up to 100 characters, text of up to 1,000 and up to 3 links. NeonFlux posts it as itself in the showcase channel (text, announcement, forum or media), as an embed with the member's name as the server shows it. In a forum or media channel each showcase becomes its own post named after its title, as a plain message with the text, the links without previews and the author's name, since the gallery shows the start of the text on the card. What does not fit into 2,000 characters is an embed there too. The author can choose up to 5 of the channel's tags, without those only staff may set. The website asks the bot for them when someone opens the page and the last look is older than 5 minutes, and an edit leaves tags that staff added in place. The first HTTPS link to a PNG, JPEG, GIF or WebP image becomes the embed image and leaves the text, and NeonFlux never opens a member's link or hosts files. The gallery of a media channel shows only attached files, so in a forum or media channel the bot then takes the copy that Fluxer made for the embed, only from Fluxer's own media address and up to 8 MB, and edits the post so that the picture is a file. That needs Attach files, and whatever goes wrong leaves the picture in the embed. Members edit and delete their own showcases on the website: an edit changes the posted message (and renames the forum post when the title changes), and a deletion deletes the message or forum post

| Task                                      | Command                                                                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| List showcases, for everyone              | `!showcase list [@member] [next]`, 10 per page with a link to each post                                                                        |
| Status, switch and help                   | `!showcase`, `!showcase on\|off`, `!showcase help`                                                                                             |
| Choose the channel                        | `!showcase channel #channel\|none`                                                                                                             |
| Limit showcases per member                | `!showcase limit <1-50>\|none`                                                                                                                 |
| Set the time between a member's showcases | `!showcase interval <30m, 2h or 1d>\|none`, from 1 minute to 7 days                                                                            |
| Who may post                              | `!showcase access`, `!showcase access allowed\|blocked [next]`, `!showcase access allow\|block\|unallow\|unblock role\|user <mentions or IDs>` |

`!showcase channel` checks that NeonFlux has View channel, Send messages and Embed links there and names what it lacks. The limit counts showcases that still exist, and the wait counts from the member's newest showcase that still exists. Showcases already posted stay in their channel when the channel changes. The access lists work like the role picker's: A block always wins, and with no allowed roles or users every member who is not blocked may post

Each post goes through publishing as a tracked post, which `!publish status <post>` shows with its showcase number. NeonFlux checks the member's current roles, the switch, the access lists, the limits and the server's automod rules right before it posts, and needs DEFCON 3. A member who is jailed, quarantined or has not accepted the server's rules cannot post or change one, or save a profile, but can still delete their own. A post or edit whose outcome Fluxer does not confirm is never sent again, and the member's request says so. Staff check it with `!publish reconcile <post>` or record it with `!publish resolve`. `!publish edit` and `!publish forget` refuse a showcase's post, so only its author changes it

### Profiles

A member's profile has a short bio of up to 300 characters, up to 3 links and an optional accent color, edited on the website. `!profile` shows the member's own profile and `!profile @member` someone else's, as an embed in the accent color. While leveling is on, a member with XP also shows their level and rank, such as `Level 12, rank #40`, the same numbers as `!rank`

A member with a birthday sign-up from `!milestone` in this server can choose on the website to show its month and day on their profile, such as `March 3`. The choice belongs to the sign-up and starts off with every new one, so it turns off when the member removes or changes the birthday, gives consent again, leaves the server or deletes their data. A profile never shows a year or an age

| Task                                                | Command                                                                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Show a profile, for everyone                        | `!profile [@member]`                                                                                                                        |
| Status, switch and help                             | `!profile status`, `!profile on\|off`, `!profile help`                                                                                      |
| Set the time between a member's `!profile` commands | `!profile cooldown <1-3600 seconds, or 30s, 5m or 1h>\|none`                                                                                |
| Who may use profiles                                | `!profile access`, `!profile access allowed\|blocked [next]`, `!profile access allow\|block\|unallow\|unblock role\|user <mentions or IDs>` |

The access lists decide who may save a profile, who may run `!profile` and whose profile it shows. The cooldown is kept in NeonFlux's memory, so a restart clears it. A shorter or removed cooldown, set in chat or on the dashboard, also ends a wait that is already running

### Content safety

Before NeonFlux posts or edits a showcase, saves a profile or shows one, the server's enabled automod `words`, `domains`, `invites` and `deceptive-links` rules read the text and the links while automod is on, in dry run too. A match blocks it and the reply or the member's request names the rule. Exempt roles pass as they do for messages, and channel scopes apply to the showcase channel and the channel of `!profile`, where a thread or forum post counts as its parent channel too. Posts and replies notify nobody: NeonFlux sends no mentions and breaks up mention syntax, such as `@everyone`, so it does not render as a mention either

## Selective backup and restore

Only the current server Owner can use `!backup`, in a verified one-to-one DM with NeonFlux. Running it in the server returns only a private hint, and a DM from anybody else gets one line that says who may use it. Archives and reports stay private and suppress mentions

An export sends the archive as one file, or as numbered parts such as `neonflux-backup-0123abcd-1of3.nfb` when it holds more than 4 MiB, one DM message per part. To inspect or preview it, attach every part to one message, in any order, with the names unchanged. After `neonflux-backup-` a name may hold up to 128 letters, digits, `-` and `_`, so rename a copy such as `neonflux-backup-0123abcd-1of3 (1).nfb` first. A message that lacks a part, or holds a part of another archive, gets a reply that names how many parts the archive has. An export and a preview answer first that they started, since a large server takes a few minutes. After an export, NeonFlux says how many settings, members with XP and channels the archive holds, and when channels hidden from it are missing there

| Command                              | Behavior                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!backup help`                       | Show the backup commands                                                                                                                                                                                                                                                                                                    |
| `!backup export config xp structure` | Export only the named categories. `!backup export` alone exports everything                                                                                                                                                                                                                                                 |
| `!backup inspect`                    | Validate the attached encrypted `.nfb` archive, every part of it, and show its metadata                                                                                                                                                                                                                                     |
| `!backup preview`                    | With an attached archive, check what a restore would change on the server as it is now and make the restore plan that can be confirmed for a day. It shows the first page of the plan, 10 items to a page, problems first. Without an archive, it shows the first page of the plan shown last. `!backup plan` does the same |
| `!backup preview match`              | As preview, and the plan also deletes the channels and categories the archive does not hold. It needs the archive                                                                                                                                                                                                           |
| `!backup preview next`               | Show the next page of that plan                                                                                                                                                                                                                                                                                             |
| `!backup items [next]`               | List the plan's items with their reasons, 10 to a page, problems first                                                                                                                                                                                                                                                      |
| `!backup confirm`                    | Run the plan to the end in the background, and post the outcome in the DM                                                                                                                                                                                                                                                   |
| `!backup status`                     | Show the owner's newest plan that is not forgotten and how far it got                                                                                                                                                                                                                                                       |
| `!backup reconcile`                  | Recheck up to 20 created items with unknown results                                                                                                                                                                                                                                                                         |
| `!backup forget`                     | Drop a settled plan and keep what it created                                                                                                                                                                                                                                                                                |

Items, confirm, reconcile and forget work on the plan NeonFlux showed the owner last, through `!backup preview` or
`!backup status`, so a confirmation runs exactly the plan the owner saw. NeonFlux remembers that plan in memory. After a
restart, or once a plan expired, send `!backup status` to pick up the owner's newest plan or attach the archive to
`!backup preview` again

A preview is the plan. NeonFlux reads the archive and the server fresh from Fluxer, decides each item and stores the
result as a plan that `!backup confirm` runs. Nothing changes until `!backup confirm` runs. The channels settings name come from one read of the server's channel list, and a check and a restore read every role, member and channel one setting may name, up to the 4,020 roles of a role panel with every required and excluded role, so a setting is never too large to check. Each item is one of these, with its
reason:

- Create: The server does not have it yet
- Update: The server has it with different values, and a restore changes it to match the archive. The preview names the
  changed fields
- Delete: Only with `match`. A channel or category on the server that the archive does not hold
- Identical: Nothing to do
- Blocked: A missing permission, a role or channel it cannot work without, a full limit or another reason keeps it out
- Left alone: Only once a restore runs. The server changed since the check, or the setting's feature refused it. The
  item keeps the reason, and the rest of the restore goes on

A role or channel that is gone is left out of a setting that works without it, such as an exempt role or a log channel,
and the preview names what was left out. A list that limits who or where, such as the roles that may use a command, is
never emptied, because an empty one means everyone. Its setting is blocked instead

The preview also says what a restore gives beyond the server as it is. It counts the items that give more permissions
than the server has now and names those permissions, and it counts the settings that turn on, because a restore copies
every on/off switch from the archive. It also counts the items with a warning, such as messages they delete or post,
but not a channel delete, which has a line of its own. An item names its changed settings in words, such as cooldown seconds, and
a channel's parent as its category. A newer preview replaces the plan nobody confirmed, so the plan a confirmation runs
is always the one the owner saw last. A preview of the same archive on an unchanged server keeps the plan and gives it another
day. A confirmed plan runs until every item is done, however long that takes. A confirmation of a plan that
a newer preview replaced, such as one made by **Check again** on the dashboard, says so and points to `!backup status`,
which picks up the newest plan, or to a new preview. The [dashboard](WEB.md#backups) also shows the preview as a
diff, asks NeonFlux to read the archive message and the server again and, for the owner, confirms and runs the plan
there. A preview names the reason when the archive cannot be read, when it was made by an older NeonFlux, when the restore
refuses the archive as a whole and when the key is missing. A large archive is checked in parts, and
`!backup status` says so while the check is still being built. A check that breaks off ends at once and leaves the
earlier plan in place, and one that got no further for 10 minutes counts as stopped. A server has at most 10 restore plans that are not
finished, so old checks cannot pile up, and `!backup preview` past that names the limit. **Check again** on the
dashboard shows its general error then. A plan frees its place when its restore finishes or it is forgotten

One confirmation runs the whole plan in the background. The reply says how many items it holds, `!backup status` shows
how far it got and NeonFlux posts the outcome in the DM when it ends. One restore runs at a time on a server, so a
confirmation while another runs says so. A restore that makes no progress for 10 minutes, such as while the bot is not
running, stops, NeonFlux posts that outcome in the DM once it runs again, and `!backup confirm` on that plan continues
it. A restore stops writing as soon as the confirming member is no longer
the server Owner or the DM is no longer verified. An identical channel is checked
again against the server, so one that changed or is gone ends as a conflict. A restore never recreates roles, moves
members or lowers DEFCON, and it deletes only with `match`. A partly finished restore is not rolled back, and a step
that finds the server changed since the preview ends as a conflict instead of overwriting it. Each restored setting goes
through its feature's own save, so revisions, role ledgers, pending deliveries and activation times follow as they do
when the setting is changed by hand. A switch that turns on is applied through that feature's own path. A message
cleanup policy that turns on or deletes more, a log destination that turns on or moves, and the cleanup or logging
module switch that resumes policies or routes that stayed on, are restored too, because the confirmation is the
authority. One made by an administrator restores as archived. The preview marks it in words first, sorts it with the
gains and counts it in the header, such as "Turns on message cleanup: messages older than 30 days in #general will be
deleted" or "Turns on logs: membership logs go to #logs". It blocks the item only when the bot cannot use that channel:
cleanup needs View channel, Read message history and Manage messages there, and logs need View channel, Send messages,
Embed links and Read message history, and the reason names the missing permissions. The same check runs again when the
item runs. A role panel that is missing returns unposted, and the preview warns that staff post it with `!roles publish <name> #channel <draft-name>`. A posted panel whose archived roles differ changes under its posted message as a staff edit does, so NeonFlux clears the reactions whose role changed as the item runs, and the preview warns about it. When it could not clear them, the next reaction on the panel or `!roles reactions <name>` finishes it. A posted panel is blocked when that edit is not possible, such as a switch to one choice, and a panel being withdrawn is blocked until that finishes

- `config`: Authored settings for moderation with how long cases are kept and the role that may view private cases,
  automod, responses, publishing drafts and templates, roles and role panels without their posted messages, greetings, tickets, leveling,
  milestones, suggestions, cleanup, metadata logs, events and their discussion thread switch, each event, schedules and
  each scheduled post, the prefix, reply style and bot nickname, analytics, voice generators, looking for group, the
  role picker, the access lists of the role picker, showcases and profiles, temporary role defaults, the newcomer
  checklist, sticky messages, security alerts and their actions, the help desk and its saved answers, showcases,
  profiles, counters, boards and every followed YouTube channel, streamer, account and game store with the role its
  alerts mention. A restore creates what is missing and updates what differs, so a setting changed since the backup
  returns to its archived value. Settings that are not in the archive stay. A setting past its feature's own limit, such
  as an automod rule that would take the server's rules past 2000 patterns together, is blocked with that reason at the
  preview, or left alone with it when its step runs, and the rest of the restore goes on
- Channels made again: Where a restore made a deleted channel again, settings that name the old channel, and mentions of
  it in their texts, name the new one. That covers up to 100 different channels in the texts of one setting
- Events and schedules: An event always returns as a draft, with no card, responses or discussion thread. A schedule
  that was on returns on, and the preview warns that it posts in its channel. A date that passed never returns and
  nothing is posted for it: A repeat whose first dates passed starts again from its next date ahead, with the dates its
  count has left, and the preview names that date. An event with no date left returns as a draft without a date, a
  schedule with no date left returns paused, and the preview says so. A repeating event leaves out a reminder further
  ahead than its stored dates reach, which `!event` and the dashboard refuse, and the preview says so. An event with the same name that is published, cancelled or
  being forgotten, and a cancelled schedule with the same name, are blocked when the restore would change them, and a
  cancelled event or schedule is not in an archive
- Other settings: The bot applies a restored nickname as itself after the step and records what Fluxer kept, as a change
  on the dashboard does. Features that keep their settings in the bot's memory, such as sticky messages, the help desk,
  voice generators, security alerts, leveling, the newcomer checklist, suggestion votes, metadata logs, analytics and the prefix, use
  each restored item at once, without a restart. A sticky message posts in its channel again, and the preview warns about
  it. Setting the role
  that may view private cases is a warning the preview counts, and so is a followed game store, which posts the offers
  that run now. An archive keeps the name of each followed channel, streamer and account beside its ID, so a restore can
  name it. A followed YouTube channel is followed again with a new
  subscription secret, which an archive never holds. The dashboard link, the member list order and presets are not in an
  archive, because `!sidebar` makes the link again, Fluxer keeps the role order and presets store nothing of their own.
  Ticket panels are not in an archive either, since each belongs to its posted message, so post them again with `!ticket
panel`
- `xp`: Current-season XP of every member who has some. The plan holds the members in items of up to 40. A restore
  creates missing profiles and sets a differing profile to the archived XP, records the correction in the leveling audit
  and leaves members who are not in the archive alone. A member whose XP changed after the check is left alone too, and
  the item's reason counts them. A member who deleted their data with `!mydata delete` after the backup was made is left
  out, at the check and again at the restore, and the item's reason counts them without naming them. That deletion also
  takes the member's XP out of the checks NeonFlux still holds. A new XP season
  since the check leaves the whole item alone. It queues no reward roles, so they follow at the member's next activity
- `structure`: Every category, text, announcement, voice, stage, forum and media channel with all its permission overwrites,
  up to the 500 channels Fluxer allows in a server. A channel keeps up to 4,019 overwrites, as many as one restore check
  reads beside its category. A check reads the members that overwrites name a hundred to a request, and one by one only
  the members Fluxer leaves out, such as members who left. It checks channels in groups that name at most 100 members,
  unless one channel alone names more, and its member reads for a group, with their waits for Fluxer's limits, end 40
  seconds after the first answer, so they reach the backend within its 60 seconds. Fluxer answers 12 such requests every
  10 seconds for the whole bot and 40 reads by ID every 10 seconds for the server, both shared with the bot's other
  work, so a member left out that the check could not read in that time is not taken as gone and blocks only the
  channel that names it, with a reason. A check takes the channels from one read of the server's channel list, while a
  restore reads each channel again before it changes it. Fluxer lists only the channels NeonFlux can view, so a check reads
  each archived channel the list leaves out by its ID. Fluxer gives the same answer for a deleted channel and for one
  NeonFlux may not view. Only with Administrator, which sees every channel, does NeonFlux take such a channel as gone
  and create it again. Without it the channel is blocked, and the reason names both ways on. An export leaves out the
  channels it cannot view, also when their category is hidden, and says so. Anything a check read that got too old for the backend before
  it was sent, such as during the Owner and DM check, is left out, so only what names it is blocked, with a reason. Names, parents, permissions, topic, NSFW, slowmode, bitrate and user limit are kept, and an announcement
  channel is restored as an announcement channel. Forum and media channels also keep their tags with name, moderation
  and emoji, default reaction, default auto-archive time, sort order, the setting that requires a tag on each post and,
  for forums, the layout. Threads and forum posts are not backed up, and other channel types are skipped. Every
  overwrite is kept exactly as the server has it, with any permission it allows or denies, and a mask above 63 bits is
  archived but cannot be written back, so that channel is blocked. A restore creates a missing channel, with categories
  first and their permissions in the creation request, and a forum or media channel with its tags in one request. It
  updates a channel that exists with different values, which can be its name, category, topic, NSFW setting, slowmode,
  bitrate, user limit, tags, forum settings, text or announcement type and permissions. An archive also keeps each
  channel's place among its siblings, and one order item after every other channel item puts the channels back in that
  order with the fewest moves and one request, as the structure editor does. A channel the archive does not hold, and a
  channel NeonFlux cannot manage, keep their places. A channel that a restore made and somebody deleted since is made
  again. A role or member that is gone is left out of a channel's permissions, and the preview marks each one it
  dropped. An overwrite for one that the server's channel already holds stays as it is
- Creations without an answer: When Fluxer never answered to the creation of a channel, that channel stays blocked for
  a day, unless `!backup reconcile` settles it sooner. The first check after that looks for a new channel with its name
  and type. It takes the first one made since as its own, and with none the channel can be created again, which
  needs Administrator for the same reason. The plan can be forgotten after that day too
- Permissions: Fluxer decides what NeonFlux may write. A change that gives permissions needs NeonFlux to hold them in
  that channel itself, and the preview names the missing permission and the fix when it does not. The preview marks
  every channel that gives more permissions than it has now, with the others
- Categories: Fluxer copies a category's permission change to every channel whose permissions equal the category's, and
  offers no way to skip that. A restore therefore changes a category's permissions only when each of those channels ends
  with the same permissions anyway, because the archive gives it the same ones or because it is a channel such as the
  dashboard link that follows its category on purpose, which the category's line names. Otherwise the category is
  blocked, and the reason names the channels and says to move them out of the category in Server structure on the
  dashboard, check again and restore, then move them back. Moving a channel does not sync its permissions
- Tickets and voice rooms: NeonFlux labels the channels its tickets and temporary voice rooms made when it exports, and
  a restore skips them, so a backup taken during a call does not bring ended rooms back as permanent channels. A
  restore also never creates, changes or deletes a channel that has a ticket or a temporary voice room now, so an old
  archive cannot undo a closed ticket
- Match: `!backup preview match` also deletes the channels and categories of the archived types that the archive does
  not hold and that the bot can see. A channel goes with its messages, files, webhooks and invites, which cannot be
  undone, so the preview counts the deletions, lists each one first and warns before confirmation. NeonFlux does not
  delete a channel that tickets or voice rooms own, one it cannot manage, or a category that would still hold a channel.
  An archive from before NeonFlux saved stage channels leaves the server's stage channels alone.
  A category whose permissions change waits for a second run while it holds a channel that follows it and that match
  deletes, since the first run deletes the channel and the next check finds the category free. Channels and categories are
  the only things match deletes, and settings and XP converge in both modes
- Configuration that names an announcement, forum or media channel restores like configuration that names a text
  channel

Archives exclude credentials, AFK text, birthdays, votes, RSVPs, member data, ticket bodies, moderation notes, audit history and live state. This is not a full server, database or message backup. An archive holds at most 40 MiB, in at most 10 parts of 4 MiB, since a restore reads every part from one message, and export refuses a larger one, so every archive can be restored. Archives from an older NeonFlux are refused by name and need a new export

Set `NEONFLUX_BACKUP_KEY` in the bot environment to a base64 32-byte key that is independent of the bot and backend
credentials. Without it, export, inspect and new previews are disabled and other features keep working. NeonFlux never
generates the key or sends it to Convex. Keep offline copies of the key and every archive, because a lost key makes its
archives unreadable and a changed key makes older archives unreadable until the old key is restored. Archives use
AES-256-GCM and are authenticated before parsing. Keys, URLs and file paths are never accepted in commands. Attachments
stored on the platform are not durable backup storage

## Server export

`!export` sends the server's NeonFlux data as readable JSON that other bots can load: Every feature's settings, leveling XP and levels, member showcases and profiles, moderation cases with their corrections and appeals. Text the owner erased with `!mod erase` stays out. It is separate from the encrypted backup above, which only restores into NeonFlux. [The export guide](EXPORT.md) documents every field of format version 2

| Command        | Behavior                                         |
| -------------- | ------------------------------------------------ |
| `!export`      | Send this server's data as a JSON file in the DM |
| `!export help` | Show what the export holds                       |

Only the current server Owner can export, in a verified one-to-one DM with NeonFlux, because the file holds private moderation data. Running it in the server returns only a private hint, and anyone else gets no answer. When Fluxer does not say who the owner is, the reply asks to try again. The bot says when an export starts, and a second one waits until the first is done. NeonFlux reads the owner and the DM from Fluxer before it starts, at least every 45 seconds while it reads and right before it sends each file. An export larger than about 4 MiB arrives as several numbered files, each a complete file of the same format. The dashboard's [Server export](WEB.md#download-your-settings) section offers the same export as a download. The server's audit log records each export, never its content

## Server analytics

NeonFlux counts server activity for the dashboard's Analytics section. It keeps counts only, never which member did what

| Command       | Behavior                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `!stats`      | Show joins, leaves, newcomer checklist completions when there are any, messages, the top three channels and the three busiest hours of the day, shown in each reader's time, for the last seven UTC days, including today |
| `!stats on`   | Start counting for this server                                                                                                                                                                                            |
| `!stats off`  | Stop counting for this server                                                                                                                                                                                             |
| `!stats help` | Show syntax                                                                                                                                                                                                               |

Like `!prefix`, these commands work for the server owner and members with Administrator or Manage community, and other members get a refusal. Analytics starts off. Enable it with `!stats on`. The dashboard has the same switch

- Member joins and leaves are counted per UTC day, and so are members who finish the [newcomer checklist](#newcomer-checklist)
- Messages are counted per channel and UTC hour. Only ordinary and reply messages from human members count, commands included. Bot, webhook and system messages are never counted
- Messages in a thread or forum post count under its parent channel. The bot learns parents from the channels it keeps and reads a channel it does not hold once, so an archived thread also counts under its parent. If that read fails, the thread's messages in that batch count under the thread itself, and the next batch reads it again

The bot sends the counts in batches about every five minutes, so the dashboard lags by that much, and `!stats` sends the
open batch first so its reply is current. A server with no activity causes no backend requests. If the backend is
unavailable the same batch is sent again and never counted twice, and a batch not saved within a day is dropped. A crash
or forced stop loses the counts not yet saved, at most the last five minutes

`!stats off` stops counting at once and drops counts not yet sent. A change on the dashboard reaches the running bot at once too: Turning analytics off stops counting and drops counts not yet sent, and turning it on resumes counting. If the bot misses that change while analytics is off, member activity makes it recheck the setting at most every ten minutes. Turning analytics off keeps existing counts. Channel and hourly counts expire after 35 days and daily join and leave counts after 400 days

## Your data

Any member can see, export and delete what NeonFlux stores about them. These commands work only in a one-to-one DM with the bot. They cover every server at once and take no `--server` selector

| Command                                        | Behavior                                                                                                                          |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `!mydata [next]`                               | List the servers where NeonFlux stores something under the member's user ID, numbered, 10 to a page, with a record count for each |
| `!mydata <number or server ID>`                | Show what it stores in that server per feature, and what deletion keeps and why                                                   |
| `!mydata export [server ID] [next]`            | Send that data as a JSON file, for every server or for one                                                                        |
| `!mydata delete <number or server ID>`         | Show what deleting the member's data in that server removes and what it keeps                                                     |
| `!mydata delete <number or server ID> confirm` | Delete it. This cannot be undone                                                                                                  |
| `!mydata help`                                 | Show syntax                                                                                                                       |

A number means the server at that place in the last `!mydata` list shown to the member. A server ID names a server the list did
not reach, and its records are counted for that server alone. When the list reached its read limit, every count says "or more" and a note says that a server can be missing. A confirmation deletes only in the server whose deletion
the member previewed last, and a newer list asks for a new preview

Deletion removes the member's AFK status, reminders, the reports they sent, board posts of their messages, their ID from the winners of giveaways, custom command cooldowns, leveling XP with its message receipts and staff corrections, greeting records, rules acknowledgment, newcomer checklist completion, role picker role checks, birthday and anniversary enrollment with the receipts of those commands, ticket drafts, event RSVPs, suggestion votes, the member's places in open groups, the member's closed suggestions, the member's showcase records, the message log records of the member's edited and deleted messages, the log records of the member's joins, departures and member changes, the audit log records about the member, such as a kick, a ban or a nickname or role change, with their reasons, the member's place in a bulk deletion's log record, which keeps the other authors, and the member's profile with any profile save from the website that the bot has not handled yet. A seat the member held goes to the next member on the event's waitlist, and suggestion cards update their vote counts. After the rules acknowledgment is deleted, the rules must be acknowledged again before features that require it work for the member. Deletion does not remove messages NeonFlux already sent, such as greetings, event cards, showcases or log entries. Delete a showcase on the website first to remove its message too

Some data stays because a rule needs it, and the reply says why:

- Moderation cases with their corrections and appeals protect the server. They are kept for the period the server chose, or until erased, and the server owner can erase a case's text
- A reported message of the member stays with its report until 30 days after the last one, without naming who reported it, and a block from reporting stays until staff lift it
- A running jail keeps the roles the member gets back, shown by `!mydata`, since it protects the server as a case does. It ends with the release
- Tickets are a support record shared with staff. A closed ticket's private content expires after the server's ticket retention, 30 days by default, and staff can erase it sooner
- The roles NeonFlux gave the member stay recorded while the member is in the server, because NeonFlux removes only roles it can prove it gave. They are deleted 30 days after the member left, or right away when the member asks after leaving
- The member's temporary voice room, with its last read name, limit, lock and region, stays recorded while it exists. A locked room also lists the members inside when it locked, until it unlocks or goes, which is not part of those members' own export
- A giveaway the member hosts keeps them as its host until it ends. After that deletion removes them from it, and the card already in the channel stays, as with other messages NeonFlux sent
- A group the member hosts stays while it is open, at most until its time runs out. Cancel it with `!lfg cancel`
- Birthday and anniversary posts already sent stay recorded until 30 days after posting, and the years the member was celebrated stay for 400 days, so no year is celebrated twice
- An open suggestion stays while staff review it. Withdraw it with `!suggest withdraw`, then delete again
- A greeting that is being sent stays until it finishes
- A board post whose outcome is unknown stays until staff settle it with `!publish reconcile` or, after a timeout, `!publish resolve`, and its removal runs then. Deletion queues the removal of every other post, which is best effort
- A message log record whose post is being sent stays until it finishes, and the log post itself stays in the log channel
- Security records are not listed: Spam detection counts and verification links keep their own expiry, watchlist entries end after 365 days or when staff remove them, and security alert records expire after 30 days
- NeonFlux keeps that the member deleted their data in the server and when, nothing else, so restoring a backup made before cannot bring the member's XP back. A backup can be restored at any time, so this record stays while NeonFlux keeps the server's data

One export part reads up to 50 pages or 5,000 records. Large records can make a part shorter. The bot sends numbered JSON files and gives the next command when more remains. Use `!mydata export next` for an all-server export or `!mydata export <server ID> next` for one server. Keep every part. A deletion that has more work left continues with the same confirmation command. Each committed page advances its position, including pages of retained records

Numbering stays fixed while paging the same server list. A fresh list invalidates the previous deletion preview. The bot keeps progress in memory for up to 15 minutes. After expiry or a bot restart, a new export starts at the beginning and deletion requires a new preview. The server audit log records the features affected by deletion without storing the deleted content

## Multiple servers

Single mode is the default. The Convex deployment sets `NEONFLUX_SERVER_ID` and leaves `NEONFLUX_SERVER_MODE` unset or `single`, and the bot serves only that server

Multi mode runs NeonFlux as a public bot that serves every server it is in, with no server list or server limit. Remove `NEONFLUX_SERVER_ID` and set `NEONFLUX_SERVER_MODE=multi` in the [backend](BACKEND.md#multi-server-scope), then restart the bot, which adopts the mode. The bot refuses to start while its own environment still sets either variable

One bot token, process and backend serve every server. Each server has its own settings, queues and DEFCON level. Membership or permissions in one server grant nothing in another

### Add the bot to a server

Server owners and managers add NeonFlux from the dashboard's **Add NeonFlux to a server** link, shown only in multi
mode. It opens Fluxer's bot authorization with the permission mask `9008694797888758`:

| Permission | Used for |
| --- | --- |
| View channel, Send messages, Embed links, Read message history | Commands, replies, panels, logs and ticket transcripts |
| Add reactions | Reaction role and verification panels, the vote reactions on suggestion cards and the entry emoji of giveaways |
| Manage messages | Delete and purge actions and message cleanup |
| Manage channels | Tickets, slowmode, channel structure restore, temporary voice rooms, the dashboard link channel, counter channels and the server structure editor |
| Manage roles | Role panels, autorole, verification roles, ticket access, lock and unlock overwrites, temporary voice room access and the member list order |
| Connect to voice, Mute members, Move members | Moving members into their temporary voice rooms and ending live stages during lockdown when `!lockdown stages on` is enabled |
| Add reactions, Manage messages | The controls card of temporary voice rooms |
| Set voice region | Fixed regions for temporary voice rooms |
| Kick members, Ban members, Time out members | Kicks, bans, timeouts, warnings and quarantine |
| View activity log | Audit entries in metadata logs |
| Manage community | Invite lists and staff names for security alerts |
| Manage webhooks | Webhook names in alert lists and log posts, and deleting unexpected webhooks when that security alert action is on |
| Manage threads | Help desk forums |
| Change own nickname | Changing the bot's own nickname in that server |
| Send messages in threads, Create public threads, Create private threads | Channel locks and ticket closes, which deny these too, because Fluxer lets a bot deny only permissions it holds |

An owner can untick permissions when adding the bot. Channel locks and ticket closes then cover threads only for those thread permissions NeonFlux still holds

### Server registration

At startup the bot reads the backend's scope, then compares the backend's active installations with the servers its token is in. It registers servers that are missing, records the removal of servers it left while offline and starts the server runtimes four at a time. Servers the bot joins later share the same limit of four starts at once. Startup stops when either list cannot be read

When the bot joins a server, it registers the server with the backend and starts that server's runtime. Repeated join notifications after a reconnect change nothing. A registration that fails is tried again after five seconds and with growing pauses up to ten minutes, until it works or the server is removed. The server's events in between are not handled. A join or a removal starts as soon as Fluxer announces it, whatever the state of the event queues and handler slots, and the joins and removals of one server are applied in the order Fluxer announced them, so a server removed and added again right away ends up served and registered. When the registration starts a new installation, NeonFlux posts one short note that says what it is and names `!help`, `!setup` and the dashboard link when `NEONFLUX_WEBSITE_URL` is set (`<website>` in single mode or `<website>/servers/<server ID>` in multi mode). It posts in the server's system channel when it may send there, otherwise in the first text channel it can send in, otherwise nowhere. A server added while the bot was offline gets the note at startup, and adding the bot again after a removal posts it again. A server that becomes temporarily unavailable keeps its runtime. When the bot is removed from a server, it stops that runtime and records the removal. A removed server keeps its data for 30 days, and adding the bot again within that time restores it. After 30 days the backend deletes that server's data, as the [backend guide](BACKEND.md#server-data-after-removal) describes. A backend scope denial stops only that server's runtime. When a shard comes back with a new session instead of a resume, a server the bot was removed from meanwhile sends nothing, so the bot reads the same two lists as at startup once every local shard is connected again and records the removal of every server that Fluxer no longer lists, unless Fluxer announced that server again meanwhile. New sessions that overlap in time share one check. A resume replays what it missed and reads no list. A failed publishing recovery call or a failed role recovery call at a server's startup is logged and skipped, and the server's features still start. The backend ages open attempts on its own. A failed first read of the role reaction jobs is logged as well, the reaction checks still run, and the jobs left from before a restart resume at the next restart. Settings that a feature keeps in memory and could not read, at the start or after a change on the website, are read again after a minute and with growing pauses up to ten minutes, or with the next event that needs them

Events for a server whose runtime is still starting wait and are handled once it has started, so a restart with many
servers does not stall other servers' handlers. A DM command or intake answer for such a server does not wait, and gets
the reply "This server is still starting. Try again in a moment". Each event type queues up to 2,000 waiting events
across servers, and a full queue drops the busiest server's oldest event, which metadata logs report as an interruption
of the connection to Fluxer

### Commands in DMs

A member's first plain DM in 24 hours that answers no ticket question gets one line that says where commands work and how to open a ticket. Later ones get no reply, and none gets one while the backend cannot say whether a question is open

Commands sent in a server apply to that server. In a one-to-one DM in multi mode, put `--server <serverId>` right after the command name:

```text
!backup --server 123 status
!ticket --server 123 help
```

The bot ignores group DMs and sends no reply if it cannot identify the channel. It rejects missing, repeated or unknown
server selectors before reading private server data. The selection applies to one message only. DM replies name their server, by its name when the bot has it and
otherwise by ID: Plain text starts with it and an embed shows it in its footer. Follow-up commands the bot writes into a
DM include `--server`, and so does the help command a syntax hint names. Replies in a server leave it out, since
commands typed there select that server, and a reply that sends the member to a DM says to add `--server` with the server's ID
instead of printing it. [`!mydata`](#your-data) covers every server and takes no selector

The bot's presence shows only `NEONFLUX_CUSTOM_STATUS`, or nothing when it is unset, so no single server's DEFCON level or backend outage changes it
