# Repository guide

This guide is for contributors who need to find code or documentation, decide where a new file belongs or prepare the development toolchain.
For the selected stack and version pins, see [technology choices](TECHNOLOGY.md)

## Layout

| Path | Contents |
| --- | --- |
| Repository root | The [license](../LICENSE), the `AGENTS.md` navigation file and the Git attribute settings |
| `.github/` | Contribution policy ([contribution-policy.json](../.github/contribution-policy.json)), issue/PR/discussion forms, labels, `CODEOWNERS`, contribution checks and GitHub Actions workflows (`ci.yml`, `contributions.yml`, `images.yml`, `site.yml`) |
| `docs/` | All repository documentation, including the public [README](README.md). The README is a regular file, with no root copy or symlink. Its moving pictures in `assets/` are filmed from the public site, and the dashboard one from the demo with the made-up server Neon Harbor |
| [projects/](../projects/) | The pnpm development workspace, shared [.dockerignore](../projects/.dockerignore), [docker-compose.example.yml](../projects/docker-compose.example.yml) (with Convex Cloud) and [docker-compose.self-hosted.example.yml](../projects/docker-compose.self-hosted.example.yml) (with self-hosted Convex) |
| [projects/bot/](../projects/bot/) | The Fluxer bot package `@neonflux/bot` and its [Dockerfile](../projects/bot/Dockerfile) |
| [projects/backend/](../projects/backend/) | The Convex backend package `@neonflux/backend` |
| [projects/contracts/](../projects/contracts/) | The shared contracts package `@neonflux/contracts` and its container build config [tsconfig.build.json](../projects/contracts/tsconfig.build.json) |
| [projects/web/](../projects/web/) | The dashboard and web verification package `@neonflux/web` and its [Dockerfile](../projects/web/Dockerfile) |
| [projects/site/](../projects/site/) | The public site package `@neonflux/site`, with the homepage, feature pages and public docs |
| [projects/evals/](../projects/evals/) | Labeled cases for the deceptive link judge, the lookalike name check, the alt-account join guard, the typo hints, the feed post selection, anti-nuke and board visibility, and the [baseline](../projects/evals/baseline.json) of cases they fail today, as [the contributing guide](CONTRIBUTING.md#detector-evals) describes |
| [projects/scripts/](../projects/scripts/) | The [heavy-task gate](../projects/scripts/heavy.mjs) that limits concurrent machine-heavy package scripts, with [its test](../projects/scripts/heavy.test.mjs), the [workspace doctor](../projects/scripts/doctor.mjs) with [its test](../projects/scripts/doctor.test.mjs), the [Effect typecheck runner](../projects/scripts/effect-tsc.mjs), the [lint runner](../projects/scripts/lint.mjs) and the repository scans it runs, each with a test that plants a violation, and what the container image workflow runs: the [release plan](../projects/scripts/image-release.mjs), the [removal of older nightlies](../projects/scripts/image-cleanup.mjs), the [registry reader](../projects/scripts/registry.mjs) both use and the [release manifest](../projects/scripts/release-manifest.mjs) |

The workspace [manifest](../projects/package.json), [workspace configuration](../projects/pnpm-workspace.yaml) and generated [lockfile](../projects/pnpm-lock.yaml) own shared dependency management.
The [Node version file](../projects/.node-version) owns the exact development runtime

## Bot package

- `src/` holds the bot source. [main.ts](../projects/bot/src/main.ts) starts the process, [config.ts](../projects/bot/src/config.ts) reads the environment and [bot.ts](../projects/bot/src/bot.ts) builds the SDK lifecycle, gateway routing, the hold on a starting server's events and the serial message pipeline
- [server-scope.ts](../projects/bot/src/server-scope.ts) routes commands to a server of the scope, and [server-runtime.ts](../projects/bot/src/server-runtime.ts) adopts the backend's scope and website origin at startup, binds one runtime and its backend adapters to each server and calls the backend's installation functions
- [backend-http.ts](../projects/bot/src/backend-http.ts) sends every backend request through the Convex client in
  [convex-client.ts](../projects/bot/src/convex-client.ts), and
  [backend-routes.ts](../projects/bot/src/backend-routes.ts) maps each request path to its backend function, whose name
  and kind the [service contract](../projects/contracts/src/service.ts) owns.
  [work-dispatcher.ts](../projects/bot/src/work-dispatcher.ts) runs the one work dispatcher, and
  [signalled-worker.ts](../projects/bot/src/signalled-worker.ts) is the wake-driven loop workers can share with
  [contained.ts](../projects/bot/src/contained.ts), which logs a failed background effect without stopping its worker.
  Its warnings name their cause only with the values [cause-fields.ts](../projects/bot/src/cause-fields.ts) lists
- [costs.ts](../projects/bot/src/costs.ts) counts the process's Fluxer requests, backend requests and events. [usage.ts](../projects/bot/src/usage.ts) reports the backend calls to the bill guard and keeps its state, and [optional-work.ts](../projects/bot/src/optional-work.ts) holds the admission that the bill guard pauses, the per-server buckets for autoresponder checks and logged webhook posts and the memory of members known to have no AFK status
- [channel-parents.ts](../projects/bot/src/channel-parents.ts) is the one source of thread parents, including the forum a command in a forum post counts as in, from Fluxerly's channel cache and one read for a channel it does not hold. [thread-memory.ts](../projects/bot/src/thread-memory.ts) indexes known threads by parent channel and server so deleting a parent channel reports the threads Fluxer removes with it, while Fluxerly's `EventContext.previous` supplies earlier snapshots of roles, channels, threads, members and servers for metadata logs. [message-revisions.ts](../projects/bot/src/message-revisions.ts) keeps recent messages and [audit-changes.ts](../projects/bot/src/audit-changes.ts) reads audit entries' before and after values for logs and security alerts. Ticket transcripts read a ticket channel and its public threads forward in [ticket-transcripts.ts](../projects/bot/src/ticket-transcripts.ts), which [ticket-worker.ts](../projects/bot/src/ticket-worker.ts) runs whenever a save is due, and [ticket-panels.ts](../projects/bot/src/ticket-panels.ts) keeps a server's ticket panels and opens a ticket from a panel reaction, and message cleanup picks the next active thread of a policy channel in [cleanup-evidence.ts](../projects/bot/src/cleanup-evidence.ts), each with its own Fluxer read
- [suggestion-forum.ts](../projects/bot/src/suggestion-forum.ts) adds and applies the status tags of suggestion posts in a forum destination, and [events.ts](../projects/bot/src/events.ts) starts and closes event discussion threads. [card-reactors.ts](../projects/bot/src/card-reactors.ts) reads who reacted on a card, for the reactions on event and group cards that the bot missed while it was away, and [refused-reaction.ts](../projects/bot/src/refused-reaction.ts) tells a member under a card for a moment why their reaction was taken back
- [protections.ts](../projects/bot/src/protections.ts) sends messages and joins to automod and security, including forwarded snapshots, attachments and webhook or other bots' messages for a server that checks them, and remembers whether each server does so their messages cost nothing while it is off. [showcase-picture.ts](../projects/bot/src/showcase-picture.ts) turns the picture of a showcase in a forum or media channel into a file, so its gallery shows it. [own-invites.ts](../projects/bot/src/own-invites.ts) asks Fluxer which invites in a message lead to the server itself, which filters leave alone. [security-memory.ts](../projects/bot/src/security-memory.ts) keeps strictly per-server bounded in-memory caches of recent member names and 7-day recent ban or jail names for zero-REST ban-evader lookalike checks
- [reply-style.ts](../projects/bot/src/reply-style.ts) builds every status, detail and list reply once, from a title, labelled fields, an optional closing note that may hold commands, mentions and times and an optional plain footer, and renders it as an embed or as plain text in the style the server chose with its prefix in [general-settings.ts](../projects/bot/src/general-settings.ts)
- [command-arguments.ts](../projects/bot/src/command-arguments.ts) holds the argument forms commands share, [paging.ts](../projects/bot/src/paging.ts) remembers where each list sent with `next` stopped, and [runtime-reload.ts](../projects/bot/src/runtime-reload.ts) brings what running features keep in memory up to date after a dashboard change or a restored backup item. [join-hold.ts](../projects/bot/src/join-hold.ts) keeps the joins the backend could not check and finishes them once it answers
- [help.ts](../projects/bot/src/help.ts) holds the one table of built-in commands that help pages and typo hints read,
  [closest-name.ts](../projects/bot/src/closest-name.ts) decides which name a typo most likely meant,
  [setup-check.ts](../projects/bot/src/setup-check.ts) owns `!setup`, `!health` with its safety audit, `!recovery` and
  the dashboard's permission check, [trouble.ts](../projects/bot/src/trouble.ts) counts what failed for each server, and
  [permission-fix.ts](../projects/bot/src/permission-fix.ts) turns a missing
  permission or role position into the sentence that names its fix, and
  [private-data.ts](../projects/bot/src/private-data.ts) answers the website's access checks for private cases with the
  bot's own reads
- `tests/` holds the bot tests, which use the SDK's in-memory transport and the in-memory backend in [backend-fake.ts](../projects/bot/tests/backend-fake.ts). [cost.test.ts](../projects/bot/tests/cost.test.ts) records how many Fluxer and backend requests one ordinary event costs with every feature configured, on a server's first message and on a warm server
- `scripts/` holds the offline [simulator harness](../projects/bot/scripts/simulate-bot.ts) for `fluxerly simulate` and the opt-in [live smoke script](../projects/bot/scripts/smoke-live.ts). The test compiler checks both and Node runs them directly. [smoke-live.example.json](../projects/bot/smoke-live.example.json) shows the live smoke configuration, and the private local copy stays ignored
- [tsconfig.json](../projects/bot/tsconfig.json) compiles `src/` into `dist/`, and [tsconfig.test.json](../projects/bot/tsconfig.test.json) checks source, tests and scripts without emitting

## Backend package

- `convex/` holds the Convex functions. [schema.ts](../projects/backend/convex/schema.ts) owns every table, [botService.ts](../projects/backend/convex/botService.ts) owns the bot's key-checked public entry points, [serviceKey.ts](../projects/backend/convex/serviceKey.ts) checks the key, [crons.ts](../projects/backend/convex/crons.ts) starts scheduled jobs and [retention.ts](../projects/backend/convex/retention.ts) runs every feature's bounded retention cleanup as one chain
- [valueDiff.ts](../projects/backend/convex/valueDiff.ts) lists the values that differ between two reads of a setting, which backup restore checks and audit log details share
- [protection.ts](../projects/backend/convex/protection.ts) evaluates messages and joins for automod and security and checks text that NeonFlux posts for members against the content rules, with the text filters in [message-filters.ts](../projects/contracts/src/message-filters.ts), which the dashboard uses too, so its preview of a filter gives the answer of the real one
- [templates.ts](../projects/backend/convex/templates.ts) and [templatesDomain.ts](../projects/backend/convex/templatesDomain.ts) own portable cross-server settings template export, dry-run preview and owner-verified apply, reusing the backup projection, import and write helpers
- `convex/_generated/` is created by the Convex CLI and kept in version control
- [dashboard-contracts.d.ts](../projects/backend/dashboard-contracts.d.ts) and [verification-contracts.d.ts](../projects/backend/verification-contracts.d.ts) are types-only exports of the website's own contracts. They re-export the shared types the website also uses and the generated types of the public functions it calls, and contain no runtime code or credentials
- `tests/` holds `convex-test` tests and `*-contract.test.ts` files that run the bot's backend adapters against an isolated backend fixture
- `scripts/` holds the evaluation of the visual check with [screenshots](../projects/backend/scripts/motion-screenshot-eval.ts) and [simulated players](../projects/backend/scripts/motion-play-eval.ts), described in [the visual check guide](CAPTCHA.md)

## Contracts package

- `src/` holds one module per feature with an Effect Schema, and a type of the same name, for every request and answer between the bot and the backend. The bot imports them as `@neonflux/contracts/<module>`
- [common.ts](../projects/contracts/src/common.ts) holds IDs, limits and other building blocks, [shared.ts](../projects/contracts/src/shared.ts) the member and actor reads that many features send, and [publishing-base.ts](../projects/contracts/src/publishing-base.ts) message content and the publishing grants, attempts and posts every posting feature shares
- [motion-captcha.ts](../projects/contracts/src/motion-captcha.ts) holds the visual check's public frame format, palette, sizes and timing, which the backend and the website share. Seeds and the whirl's way stay in the backend
- [permission-names.ts](../projects/contracts/src/permission-names.ts) holds Fluxer's titles for each permission bit,
  which the backend and the website show because they cannot load the SDK. A bot test compares every entry with the SDK
- [security-guards.ts](../projects/contracts/src/security-guards.ts) holds shared pure security helpers: invisible-character stripping, lookalike name skeletons, attachment extension matching, snowflake creation timestamps and server-local alt-account risk evaluation
- [templates.ts](../projects/contracts/src/templates.ts) holds the portable settings template schema, personal-field sanitizer, reference extractor, ID rewriter, 4-tier catalog matcher, ID map parser and apply ordering shared by the backend and the website
- A module imports only these base modules and the modules of the features it builds on, never in a cycle
- The backend decodes requests with `decode` from [validation.ts](../projects/backend/convex/validation.ts), and each bot `-store.ts` decodes the answers

## Web package

- `src/routes/` holds TanStack Router file routes for the dashboard, verification page, the session API, which also signs out, the verification API, the MCP endpoint (`/api/mcp`) and Fluxer OAuth sign-in
- `src/server/` holds OAuth, session and verification server handlers that run only on the web server
- [dashboard.tsx](../projects/web/src/dashboard.tsx) owns sign-in state and which page shows, [shell.tsx](../projects/web/src/shell.tsx) draws the frame around it, [area-page.tsx](../projects/web/src/area-page.tsx) an area's own page and [save-bar.tsx](../projects/web/src/save-bar.tsx) the bar that saves every changed form of a page. [dashboard-location.ts](../projects/web/src/dashboard-location.ts) places every section in an area and a feature, and [server-picker.tsx](../projects/web/src/server-picker.tsx) holds the server picker. [dashboard-sections.tsx](../projects/web/src/dashboard-sections.tsx) lists the sections and loads each one's code on first use, and every section subscribes to its own live data. [drafts.ts](../projects/web/src/drafts.ts) keeps unsaved drafts in session storage, [editing-presence.tsx](../projects/web/src/editing-presence.tsx) tracks and renders active section editors, and [catalog.tsx](../projects/web/src/catalog.tsx) loads and refreshes a server's channels and roles
- Other `src/` files hold dashboard settings sections, the [overview](../projects/web/src/overview.tsx), the [audit
  log](../projects/web/src/audit-log.tsx), the [recovery inbox](../projects/web/src/recovery-inbox.tsx), the [backup
  restore](../projects/web/src/backup-restore.tsx), [private cases](../projects/web/src/private-cases.tsx), the [member
  role picker](../projects/web/src/role-picker-member.tsx), the [search picker](../projects/web/src/search-picker.tsx),
  the [message builder](../projects/web/src/message-builder.tsx), the [verification
  page](../projects/web/src/verification-page.tsx), the [motion canvas](../projects/web/src/motion-canvas.tsx) and the
  [Turnstile widget](../projects/web/src/turnstile.tsx)
- [onboarding-checklist.tsx](../projects/web/src/onboarding-checklist.tsx) holds the newcomer checklist section
- [change-table.tsx](../projects/web/src/change-table.tsx) shows changed settings with their before and after values, for the backup restore check and the audit log's Details
- [server-export.tsx](../projects/web/src/server-export.tsx) holds the owner's server export download, [templates-settings.tsx](../projects/web/src/templates-settings.tsx) holds the Settings templates export and cross-server import section
- [showcase-settings.tsx](../projects/web/src/showcase-settings.tsx) holds the showcase and profile sections, and [showcase-member.tsx](../projects/web/src/showcase-member.tsx) and [profile-member.tsx](../projects/web/src/profile-member.tsx) hold their member pages
- [voice-room-member.tsx](../projects/web/src/voice-room-member.tsx) holds a room owner's member page, and [command-rules-settings.tsx](../projects/web/src/command-rules-settings.tsx) the Command rules section
- [structure-editor.tsx](../projects/web/src/structure-editor.tsx) holds the server structure editor, whose live diff [structure-diff.ts](../projects/web/src/structure-diff.ts) builds from the change functions in the [structure contracts](../projects/contracts/src/structure.ts) that the backend's [structureDomain.ts](../projects/backend/convex/structureDomain.ts) merge also uses
- `src/routeTree.gen.ts` is generated by TanStack Router and kept in version control. Nitro builds `.output/`, which stays ignored
- [page-parts.tsx](../projects/web/src/page-parts.tsx) and the `*-parts.tsx` files hold what several sections share, such as lists of things a person made. [styles.css](../projects/web/src/styles.css) holds the shared look, each area has a stylesheet of its own, and [folding.css](../projects/web/src/folding.css) lays pages out around a folding phone's hinge
- `tests/` holds component and server handler tests. `node --import tsx tests/browser/demo.mjs` serves the dashboard with an in-memory backend, a simulated bot and a made-up server, to look at it without a login

## Site package

- [src/pages/index.astro](../projects/site/src/pages/index.astro) holds the homepage: The box, what is in it, one evening in a server and the code, and [src/pages/features/[feature].astro](../projects/site/src/pages/features/[feature].astro) builds a page for each entry in [src/features.js](../projects/site/src/features.js), which holds their words. [src/layouts/Home.astro](../projects/site/src/layouts/Home.astro) is the frame around both, with the head and the top bar. [src/components/SiteFooter.astro](../projects/site/src/components/SiteFooter.astro) is the footer of every page, docs included, and [src/styles/travel.css](../projects/site/src/styles/travel.css) says how one page turns into the next. [src/areas.js](../projects/site/src/areas.js) holds the five areas and places every feature guide in one
- [src/scripts/home.js](../projects/site/src/scripts/home.js) draws the homepage's opening with WebGL2, [src/scripts/steps.js](../projects/site/src/scripts/steps.js) moves its first three places in steps, [src/scripts/feature.js](../projects/site/src/scripts/feature.js) starts a feature page, and [src/scripts/site.js](../projects/site/src/scripts/site.js) runs the menu for both. [src/scripts/motion.js](../projects/site/src/scripts/motion.js) runs the animations switch and [src/scripts/copy.js](../projects/site/src/scripts/copy.js) every copy button, in the guides too. `src/components/examples/` holds the working examples, and each has a script of the same name in `src/scripts/examples/` that [src/scripts/scenes.js](../projects/site/src/scripts/scenes.js) loads when the example comes near. [src/excerpts.js](../projects/site/src/excerpts.js) reads the lines of code the homepage shows from the bot and the backend
- [src/styles/site.css](../projects/site/src/styles/site.css) styles the shared frame, [src/styles/home-critical.css](../projects/site/src/styles/home-critical.css) the opening, [src/styles/home.css](../projects/site/src/styles/home.css) the scenes below it, [src/styles/feature.css](../projects/site/src/styles/feature.css) the feature pages, [src/styles/features.css](../projects/site/src/styles/features.css) the page with every feature and [src/styles/lost.css](../projects/site/src/styles/lost.css) the page for a wrong address. Every page shares [src/styles/fonts.css](../projects/site/src/styles/fonts.css) for the typefaces in `src/fonts/`, [src/styles/foot.css](../projects/site/src/styles/foot.css) for the footer and [src/styles/stream.css](../projects/site/src/styles/stream.css) for the moving light
- [src/components/Seo.astro](../projects/site/src/components/Seo.astro) and [src/seo.js](../projects/site/src/seo.js) write what search engines and link previews read, [src/search-files.mjs](../projects/site/src/search-files.mjs) writes `sitemap.xml`, `robots.txt`, `_redirects` and the hashed CSP `_headers` after each build, [src/licenses.mjs](../projects/site/src/licenses.mjs) puts the docs search's license beside its scripts, and [scripts/indexnow.mjs](../projects/site/scripts/indexnow.mjs) notifies IndexNow of new, changed and removed pages compared with the last acknowledged `indexnow-pages` workflow artifact. The first run submits the full sitemap. A failed notification leaves the previous snapshot in place
- [src/dashboard-url.js](../projects/site/src/dashboard-url.js) holds the dashboard address that the site's buttons open
- `public/` holds the art, icons and share pictures. Astro builds the site into `dist/`, which stays ignored
- [wrangler.jsonc](../projects/site/wrangler.jsonc) configures Cloudflare Workers Static Assets deployment for `dist/`
- `content/docs/<version>/` holds each docs version's Markdown pages, with `meta.json` listing the sidebar. [src/docs/versions.js](../projects/site/src/docs/versions.js) lists the versions and decides each one's address
- [src/pages/docs/[...slug].astro](../projects/site/src/pages/docs/[...slug].astro) builds every page of every version, with [src/layouts/Docs.astro](../projects/site/src/layouts/Docs.astro), [src/styles/docs.css](../projects/site/src/styles/docs.css) and [src/scripts/docs.js](../projects/site/src/scripts/docs.js) for the layout, search and code copying
- `tests/` holds checks of the version rules and of the build, such as every internal link, and `tests/browser/` runs the scripts of the built site in Chromium

## Find a feature

From `projects/`, `pnpm run feature welcome` finds the bot, backend, shared contract, dashboard, public guide, MCP tool and matching tests for Greetings. Other section names and search terms work the same way. The lookup uses the table below and dashboard registrations

Each feature uses the same file prefix in both packages.
In the bot, `<prefix>-command.ts` owns command grammar, `-management.ts` owns management replies, `-permissions.ts` owns native permission checks, which actions read fresh, `-store.ts` decodes backend answers with the feature's shared schemas and `-worker.ts` runs scoped background work.
In the backend, `<prefix>.ts` owns queries and mutations, `Domain.ts` owns domain rules, `Store.ts` owns state helpers and `Validators.ts` owns persisted shapes.
The requests and answers between them live in the feature's module of the [contracts package](#contracts-package)

| Feature | Bot `src/` prefix | Backend `convex/` prefix | Contracts `src/` module |
| --- | --- | --- | --- |
| Bot foundation, AFK and responses | `bot`, `main`, `config`, `cache-snapshots`, `reply-style`, `backend-http`, `backend-routes`, `backend-clock`, `convex-client`, `costs`, `message-revisions`, `protections`, `member-evidence`, `channel-parents`, `thread-memory`, `audit-changes`, `afk`, `response`, `responses` | `schema`, `botService`, `serviceKey`, `crons`, `retention`, `validation`, `protection`, `afk`, `response`, `responses` | `common`, `shared`, `afk`, `responses` |
| Moderation, automod, security and appeals | `moderation`, `safety-permissions`, `action-executor` | `moderation`, `appeals` | `moderation`, `appeal`, `security-guards` |
| Private cases on the website | `private-data` | `privateData` | `private-data` |
| Publishing and scheduled publishing | `publishing`, `schedule`, `civil-calendar` | `publishing`, `schedules`, `civilDomain` | `publishing-base`, `publishing`, `schedules`, `civil` |
| Role panels, rules and autorole | `role`, `roles`, `autorole` | `role`, `roles`, `autorole` | `roles` |
| Role picker and member access | `rolepicker` | `rolePicker`, `memberAccess` | `role-picker` |
| Temporary roles | `temprole` | `temporaryRoles` | `temporary-roles` |
| Newcomer checklist | `onboarding` | `onboarding` | `onboarding` |
| Setup presets | `preset` | `presets` | `presets` |
| Welcome and goodbye | `welcome` | `greeting`, `greetings` | `greetings` |
| Tickets | `ticket`, `tickets` | `ticket`, `tickets` | `tickets` |
| Forum help desk, saved answers and thread budget guard | `helpdesk` | `helpDesk` | `helpdesk` |
| Showcases and profiles | `showcase`, `profile` | `showcases`, `profiles`, `memberContent` | `showcases`, `profiles`, `member-content` |
| Message leveling and voice XP | `level`, `leveling`, `voice-xp` | `leveling` | `leveling` |
| Member reports | `report`, `reports` | `reports` | `reports` |
| Link previews | `links`, `social-links` | `linkPreviews` | `link-previews` |
| Events, birthdays and suggestions | `event`, `events`, `milestone`, `suggestion` | `events`, `milestones`, `suggestions` | `events`, `milestones`, `suggestions` |
| Message cleanup and metadata logs | `cleanup`, `metadata-log` | `cleanup`, `metadataLogs` | `cleanup`, `metadata-logs` |
| Security alerts and invites | `alerts` | `alerts` | `alerts` |
| Server-wide lockdown | `lockdown` | `lockdown` | `lockdown` |
| Anti-nuke | `antinuke` | `antiNuke` | `anti-nuke` |
| Jail | `jail` | `jail` | `jail` |
| Bot-only staff rights | `rights` | `rights` | `rights` |
| Selective backup | `backup` | `backup` | `backup`, `permission-names` |
| Readable server export | `server-export` | `serverExport` | `server-export` |
| Settings templates | None | `templates` | `templates` |
| Server structure editor on the website | `structure` | `structure` | `structure` |
| Server analytics | `analytics` | `analytics` | `analytics` |
| Temporary voice rooms, their controls card and website page | `voice` | `voice` | `voice` |
| Rules for built-in commands | `command-rules` | `commandRules` | `command-rules` |
| Looking for group | `lfg` | `lfg` | `lfg` |
| Finding members by name on the website | `member-search` | `memberSearch` | `dashboard` |
| Members on the verification page, who never has to verify, and the kick for who does not in time | `verification-desk`, `verification-waits` | `verificationDesk`, `verificationWaits`, `rulesStanding` | `verification`, `roles` |
| Help, setup, health, recovery inbox and permission fixes | `help`, `setup-check`, `permission-fix` | `setupCheck`, `recovery` | `setup` |
| Twitch live alerts and the EventSub callback | `twitch`, `follow` | `twitch`, `http` | `twitch` |
| Bluesky and X feeds and Free games | `feed`, `follow` | `feed` | `feeds` |
| YouTube upload alerts and the WebSub callback | `youtube`, `follow` | `youtube`, `http` | `youtube` |
| Sticky messages, dashboard link and member list order | `sticky`, `sidebar`, `memberlist` | `sticky`, `sidebar`, `memberList` | `sticky`, `sidebar`, `member-list` |
| Counter channels | `counter` | `counters` | `counters` |
| Starboards and other boards | `board` | `boards` | `boards` |
| Personal reminders | `remind` | `reminders` | `reminders` |
| Giveaways by reaction | `giveaway` | `giveaways` | `giveaways` |
| Multi-server scope and installations | `server-scope`, `server-runtime`, `install-note` | `serverScope`, `serviceGuard`, `installations` | `service` |
| Background work dispatch | `work-dispatcher` | `workDispatch`, `workSignal` | `service` |
| Optional work limits and the bill guard | `optional-work`, `usage` | `usage` | `service` |
| Dashboard | `dashboard`, `general-settings` | `dashboard`, `configuration`, `generalSettings` | `dashboard`, `general` |
| Web verification | `verification` | `verification`, `motionCaptcha`, `captchaDomain`, `turnstile` | `verification` |
| Audit log and member data rights | `member-data` | `auditLog`, `auditRedactor`, `configurationChange`, `memberData` | `member-data` |

Keep one-consumer code in its owning package, and introduce a shared package only for a demonstrated shared responsibility.
Update this guide when ownership or navigation changes

## Prepare the toolchain

Install the Node version in `projects/.node-version` and a pnpm 12 bootstrap, then run the following from `projects/`

```sh
pnpm install --frozen-lockfile
pnpm run check
```

pnpm selects the exact version pinned in the workspace manifest.
The fast loop is `pnpm run verify:changed`. Add `--plan` to print the selected steps. Changes confined to repository guides run just the repository scans

The aggregate check checks formatting with Prettier, then runs the lint, then the tests of the workspace scripts, then the contracts typecheck, then the backend checks, then the bot typecheck, build and tests, then the web build, which regenerates the route tree, and the web typecheck and tests, then the site build and tests.
Tests need no live credentials. Dashboard browser journeys use `pnpm --dir web exec playwright install --only-shell chromium` once and `pnpm --filter @neonflux/web run test:browser` after that. The same browser checks the public site with `pnpm --filter @neonflux/site run test:browser` once that is built. The browser runs on synthetic data through the in-process backend, message worker and simulated Fluxer transport. CI runs these journeys separately.
The opt-in live smoke runs separately through `pnpm run smoke:live` and is not part of the aggregate check

Use `pnpm run build` to compile the bot, website and public site and `pnpm run start` to run the bot's last build.
During development, `pnpm run dev:bot` runs the bot from its source and restarts it on changes, `pnpm run dev:web` runs the website, `pnpm run dev:site` runs the public site and `pnpm run deploy:dev` publishes the backend once to the development deployment.
The bot and website read a private `.env` described by their `.env.example`, and the backend's `.env.example` is a template for the Convex CLI's `.env.local` with `CONVEX_DEPLOY_KEY` for Convex Cloud or commented `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` for self-hosted Convex. See [the self-hosting guide](SELF_HOSTING.md), [the bot guide](BOT.md), [the backend guide](BACKEND.md) and [the dashboard guide](WEB.md) for environment setup. Use `pnpm run deploy:prod` to deploy the backend to self-hosted Convex or production and staging Convex Cloud deployments, `projects/docker-compose.self-hosted.example.yml` or `projects/docker-compose.example.yml` for Compose deployments, `projects/bot/Dockerfile` and `projects/web/Dockerfile` (build context `projects/`) to build the GHCR container images, and `CLOUDFLARE_WORKER_NAME` with `pnpm --filter @neonflux/web run build:cloudflare` to target separate staging and production Cloudflare Workers

## Generated and local files

- Regenerate the lockfile through pnpm when dependency inputs change, review it and verify a frozen install
- Regenerate `convex/_generated/` against a configured deployment after changing the backend schema or function interfaces, as described in [the backend guide](BACKEND.md)
- Dependency installs, compiler output, build caches and private `.env` files stay ignored through the [workspace ignore rules](../projects/.gitignore) and each package's own `.gitignore`
- Keep ignore rules at workspace or package scope, not in a root `.gitignore`. Use Git's local `.git/info/exclude` for repository-root machine files
- The [workspace configuration](../projects/pnpm-workspace.yaml) allows build scripts only for the reviewed `esbuild` versions that Convex and the web build tools need, and exempts the pinned SDK release from the minimum release age. Review a changed script or version before updating these entries
