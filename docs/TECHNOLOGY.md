# Technology choices

This document is for contributors who change the toolchain, runtime, dependencies or delivery setup.
It records the selected technology, why it was selected, where each version is pinned and what remains planned.
Feature behavior and its limits are documented in [the bot guide](BOT.md), [the backend guide](BACKEND.md) and [the dashboard guide](WEB.md)

## Selected stack

| Area                   | Selection                                                                                                                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot SDK                | [Fluxerly.js](https://github.com/NeonTechSpace/Fluxerly.js) as `@neontechspace/fluxerly` 1017.1.0: `@neontechspace/fluxerly/effect`, `/preflight`, `/panels`, `/bulk`, `/health` and `/otel` in the bot, `/core` in shared contracts, and `/core` and `/edge` in the backend and website |
| Runtime composition    | Effect 4                                                                                                                                                                                                                                                                                 |
| Language and modules   | TypeScript 7 with ECMAScript modules in the bot, backend, contracts and dashboard packages, and JavaScript modules in the public site                                                                                                                                                    |
| Runtime                | Node.js 26                                                                                                                                                                                                                                                                               |
| Backend and database   | Convex, which the bot reaches with the Convex client library                                                                                                                                                                                                                             |
| Website                | React 19, TanStack Start, TanStack Router, TanStack Query, Vite 8, Nitro 3 release candidate and Tailwind CSS 4                                                                                                                                                                          |
| Public site and docs   | Astro 7 with static output, Pagefind for search                                                                                                                                                                                                                                          |
| Package manager        | pnpm 12 workspace                                                                                                                                                                                                                                                                        |
| Container distribution | Multi-arch Docker images (`ghcr.io/neontechspace/neonflux-bot` and `ghcr.io/neontechspace/neonflux-dashboard`) published through GHCR                                                                                                                                                    |

## Bot

The bot runs on the SDK's native Effect lifecycle through `runBot`, with background workers as scoped Effect fibers
rather than a separate scheduler.
Command parsing uses the SDK's public `commands.parseQuoted` parser, with no separate command framework.
Help and typo suggestions use one command table. Suggestions use the bot's own matcher in
[closest-name.ts](../projects/bot/src/closest-name.ts) rather than the SDK's `commands.suggest`, whose closeness cannot
be tightened and which answers common words such as `hello` with a command

Single-server mode checks messages in one serialized `messageCreate` pipeline with 12 API slots.
In both modes a command or a reaction on a card then runs beside the event handlers, eight at a time per server and in order for each member, so
a slow one holds up nobody else.
Multi-server mode is sized for a public bot on one shared client.
Event handlers run eight at a time with the SDK's guild partitioning, so events of one type from one server stay in
order while other servers proceed.
The SDK REST limits are 16 API slots, two media slots, a queue of 512 requests and 4 MiB of queued JSON, which leaves
room for many servers without unbounded queueing.
The SDK's automatic sharding counts the bot's servers at connect and uses one shard per 2,000, below Fluxer's limit of
2,500 servers per shard.
Server runtimes start four at a time, at startup and on later joins alike, so a restart or a burst of joins does not
start every server against the backend at once.
A starting server's events wait in the SDK's per-server queue through the `partitionReady` hook of the
guild-partitioned handlers. Each routed event name holds up to 2,000 waiting events instead of the SDK's default 256,
warns when a handler runs past 30 seconds without completing, and
the two events that a server availability frame carries have a 1 GiB byte limit instead of 4 MiB, because the SDK
counts each at the size of the whole frame

The bot owns its Fluxer token and every provider operation.
It decodes every backend answer with the [shared contracts](#shared-contracts) and takes its types from them, so no backend implementation code enters the bot's executable.
The bot calls the backend's public functions with the `convex` package, the same exact version as the backend and website. Requests use its HTTP client, one per request, so each keeps its own abort signal and five-second timeout, and mutations skip that client's queue so concurrent requests still run in parallel. The WebSocket client would run every mutation of the process one after another, so the bot uses it only for its one work signal subscription. Node 26 provides the global `WebSocket` it uses. The package also brings its own command-line dependencies, such as `esbuild` and `prettier`, into the bot's install, which matters for the bot container image

Selective backup encryption uses Node's built-in `node:crypto` with AES-256-GCM, without a compression or archive dependency. Backup archive downloads validate attachment URLs against the instance's media endpoint, and also against `apiPublic` when the resolved Fluxer instance sets `proxyAttachmentsThroughApi`

When `NEONFLUX_CACHE_SNAPSHOT_DIR` is set, [cache-snapshots.ts](../projects/bot/src/cache-snapshots.ts) wraps Fluxerly's `createFileCacheSnapshotStore(dir, { kinds: ["guilds", "channels", "roles"] })` through `cache.snapshotStore` to hydrate and persist only structural guild, channel and role caches across restarts, leaving members, voice states, users, messages and direct messages off disk. In memory, the bot enables bounded `guilds`, `members`, `roles`, `channels` and `voiceStates` caches while keeping `messages`, `users` and `directMessages` out of RAM. The bot attaches `@neontechspace/fluxerly/otel`'s `createMetricsObserver` to its `observe` hook and diagnostics, and when `NEONFLUX_HEALTH_PORT` is set it serves `/livez` and `/readyz` on loopback through `@neontechspace/fluxerly/health`'s `createHealthProbe`

The container image and `pnpm run start` run Node with `--optimize-for-size`. The bot holds about 50 to 90 MB of live data, mostly its own code, the SDK and the shared contracts, while V8 by default lets the heap grow to several times that before it collects, and hosts that bill memory bill the difference around the clock. In an offline load test with the SDK's test client, the process averaged 187 MB instead of 324 MB with one server and 196 MB instead of 349 MB with 100, for less than 1 ms more CPU per message. Node does not accept the option in `NODE_OPTIONS`, so a start command of its own must name it

### Background work dispatch

Background workers run only when there is work. One dispatcher per bot process asks the backend which servers have due work for each worker, from bounded reads of global indexes, and wakes only those servers' workers. It does not poll on a short interval. It asks at startup, at once when the backend's work signal changes, at the next due time a dispatch or a mutation answer reports, and otherwise every ten minutes while push is healthy (or every 30 seconds if push is unavailable). Passes start three seconds apart, except that up to four of them follow changes of the signal at once, so clicks on the dashboard run right away. Full pages are read back to back up to ten per pass, and failures back off from 10 seconds to at most five minutes, with one early try per backoff when the work signal changes. Greetings, role reactions and level credits stay event driven. See [the backend guide](BACKEND.md#background-work-dispatch) for the signal and the due times

Each bot request is one billed Convex function call. The bot's functions check a key derived from the bot secret themselves, so no HTTP action runs in front of them

The idle counts below are checked by a [bot test](../projects/bot/tests/cost.test.ts) that runs an idle bot through a simulated day against an in-memory backend and counts its function calls, so a change that adds idle calls fails it. It does not read Convex's bill. The busiest dispatch is computed from the code, and every count excludes worker requests for work that is due

| Billed Convex calls per day | Count                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle server                 | None                                                                                                                                                 |
| Idle bot                    | About 159: 144 safety passes, 14 batched usage reports and the work signal's first read, plus one more pass and read after each restart or reconnect |
| Worker request for due work | 1                                                                                                                                                    |
| Busiest dispatch            | At most 28,800 passes of one call each, plus extra pages and one signal read for each change of the work signal                                      |

The calls below come with activity on a server that has seen a message of the member before. The same [bot test](../projects/bot/tests/cost.test.ts) checks them, except the analytics row

| Billed Convex calls of activity                 | Count                                                                                                                                                                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Member message                                  | 1 while automod or another message protection is on, otherwise none                                                                                                                                      |
| Message of the owner, an Administrator or staff | None at DEFCON 3                                                                                                                                                                                         |
| Message that earns XP                           | 1 more                                                                                                                                                                                                   |
| Text that fires no autoresponder's trigger      | None                                                                                                                                                                                                     |
| Reread of what the bot remembers                | At most once an hour while such events arrive: 1 for the prefix, reply style and command rules, 1 for log routing, 2 for role panels, 1 for suggestion cards and 1 for event cards. Changes are read at once, so this only bounds a change the bot missed |
| Analytics                                       | 1 every five minutes while members are active and analytics is on                                                                                                                                        |

[Free games](BACKEND.md#free-games) shares the feed poller. At the normal 15-minute interval each active store and region adds up to 96 checks per day across all servers. Epic uses one HTTP request per check. GOG uses one, and one more for each giveaway. Steam uses one for discovery and one batched storefront request when there are candidates

[Bluesky and X feeds](BACKEND.md#bluesky-and-x-feeds) add no call while a deployment follows no account. While it follows any, computed from the code and not read from a bill:

| Feed polling per day                       | Count                                              |
| ------------------------------------------ | -------------------------------------------------- |
| Billed Convex calls of one tick            | 3: The action, its claim and its record            |
| One Bluesky account                        | 288 ticks, so 864 calls and 288 reads              |
| One X account                              | 48 ticks, so 144 calls and 48 reads                |
| Up to 50 accounts and game stores          | 288 ticks, so 864 calls, since they are read together every five minutes |
| Worst case for any number of accounts      | 1,440 ticks, so 4,320 calls and 72,000 reads       |
| Each post found, or each account looked up | 1 more call, plus the worker requests that send it |

What X bills is bounded separately by its monthly read cap

The [bill guard's](BACKEND.md#bill-guard) usage report runs at most every five minutes while active (batching at least 10 new calls when idle, or about 14 calls a day on an idle bot)

## Shared contracts

The [contracts package](../projects/contracts/) `@neonflux/contracts` holds one Effect Schema for every request and answer that passes between the bot and the backend.
The backend decodes each bot request with its schema, which refuses unknown keys, and the bot decodes each answer with its schema, so each data shape is written once and both sides check it.
Both take their TypeScript types from the schemas. Rules that need stored state, such as authorization, freshness and uniqueness, stay in the backend's functions.
The package exports its TypeScript source as `@neonflux/contracts/<module>`, with no build step. Node runs it through type stripping, Convex bundles it into the backend functions and Vite bundles it for the website.
Node does not strip types in files under `node_modules`, so [the bot Dockerfile](../projects/bot/Dockerfile) compiles `@neonflux/contracts` with [tsconfig.build.json](../projects/contracts/tsconfig.build.json) into `dist/*.js` and rewrites the staged manifest before `pnpm deploy --prod` packages the runtime image

## Backend

Convex was chosen for its best-in-class live-update UX (reactive dashboard subscriptions, end-to-end typed functions and transactional state) and because its backend is source-available and self-hostable under FSL-1.1-Apache-2.0 (converting to Apache 2.0 after two years, with Apache 2.0 client SDKs).
Convex owns durable state that the bot and dashboard share, separately from the bot image.
One deployment serves the bot's key-checked functions and work signal, the dashboard's live subscriptions and scheduled cleanup.
Domain validation, reservations and retention live in Convex functions, while the bot keeps fresh platform permission reads and native writes.
Development targets a Convex cloud development deployment with a deployment-specific key and no CLI account login.
See [the backend guide](BACKEND.md) for setup and the bot's function contract

## Website

The website hosts the authenticated configuration dashboard and the web verification page.
The OAuth client secret stays on the web server, while the Convex deployment owns the application ID and the website origin. The Fluxer access token stays private in Convex, and the refresh token stays in a cookie that the web server encrypts and browser scripts cannot read. Otherwise the browser holds only an opaque, revocable session capability.
Dashboard authorization belongs to the trusted server and backend, and bot credentials never reach the website or browser.
Cloudflare Turnstile can gate verification starts through server-side token validation in Convex, without another package dependency. It is optional for the host and for each server.
The visual check is drawn on a browser canvas from motion the backend hands out piece by piece, as described in [the visual check guide](CAPTCHA.md).
See [the dashboard guide](WEB.md) for setup

## Public site

The homepage, feature pages and public docs show every visitor the same thing, so Astro builds them into static files that any static host can serve. Only the dashboard and the verification page need a server, so they stay on TanStack Start at their own address. `compressHTML` is on, so a space between a word and an inline tag on the next line has to be written out. The homepage's WebGL2 animation is written without a library. Each feature page has its own address and first HTML for search engines. Every move is a full page load, and the browser's own view transitions carry the shared parts across.
The docs are Markdown rendered with Astro's own Markdown tools and a custom code colour theme, and Pagefind builds their search index after the site build. Each version sits in its own folder, so a version's text never changes when a newer one is written. See [the dashboard guide](WEB.md#public-site) for running it and [the contributing guide](CONTRIBUTING.md#public-docs) for changing the docs

## Versioning and release stages

NeonFlux uses [Epoch Semantic Versioning](https://antfu.me/posts/epoch-semver), with this SemVer-compatible version format:

```text
(EPOCH * 1000 + MAJOR).MINOR.PATCH[-nightly.YYYYMMDD.N]
```

The epoch identifies a major project generation.
Within an epoch, MAJOR increases for breaking changes to schema, contracts, configuration, environment variables, or deployment behavior, MINOR for backward-compatible features and PATCH for backward-compatible fixes.
MAJOR ranges from 0 to 999 with this mapping.
The suffix identifies the release channel separately from the core numbers

| Suffix                | Meaning                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-nightly.YYYYMMDD.N` | Build of `main`, where `YYYYMMDD` is the UTC build date and `N` is the workflow run number. A maintainer starts each one by hand until the first Stable release, and [they start by themselves](RELEASING.md#automatic-nightlies) after it. It can include breaking changes at any time |
| No suffix             | Stable release supported for public use                                                                                                                               |

There is no literal `-none` suffix.
The next Stable version is measured against the last Stable release, not the last nightly.
The first Stable public generation is called Epoch 1 and starts at `1000.0.0`, not `1.0.0`, whatever breaking changes its nightlies carried along the way.
Later cycles accumulate compatibility changes against their Stable starting version, so repeated breaking changes before the next Stable increase MAJOR once rather than once per commit.
A larger change can raise the target version, while an intentionally chosen epoch target never drops

Nightlies can include breaking changes against any earlier nightly, including after the first Stable.
Only between Stable releases does the version communicate compatibility: MAJOR for breaking changes, MINOR for compatible features and PATCH for compatible fixes.
Under SemVer precedence, prerelease nightlies such as `1000.1.0-nightly.20261205.12` sort below their corresponding Stable `1000.1.0` and sort chronologically by UTC date and run number.
A nightly carries the lowest version the next Stable can have, so it sorts below that Stable whatever its size turns out to be.
Every Stable release is made [from the newest nightly](RELEASING.md#stable-comes-from-the-newest-nightly) and nothing else

| Example release                              | Version string                 |
| -------------------------------------------- | ------------------------------ |
| First stable release                         | `1000.0.0`                     |
| Nightly build after the first stable release | `1000.0.1-nightly.20261205.12` |
| Compatible bug fix                           | `1000.0.1`                     |
| Compatible feature                           | `1000.1.0`                     |
| Breaking change within Epoch 1               | `1001.0.0`                     |
| Next major project generation                | `2000.0.0`                     |

Git release tags carry a leading `v` prefix, such as `v1000.0.0`.
Public documentation folders (`projects/site/content/docs/<version>/`) and version strings use the bare Epoch SemVer number without `v`, such as `1000.0.0`.
Container image tags use bare Epoch SemVer and channel tags (`:nightly`, `:1000.0.1-nightly.20261205.12`, `:1000.0.0`, `:1000.0`, `:latest`, `:sha-<commit>`), and the OCI version of an image index is the bare Epoch SemVer string (`1000.0.0`) for a Stable or the full nightly version (`1000.0.1-nightly.20261205.12`).
See [the releasing guide](RELEASING.md) for promotion, [container image tags](RELEASING.md#container-image-tags) and [public docs snapshots](RELEASING.md#public-docs-snapshots)

## Version ownership

- Node: The exact development version lives in [projects/.node-version](../projects/.node-version). The workspace manifest's `engines.node` keeps the supported major range, not a second exact pin
- pnpm: The exact version lives in `packageManager` in [projects/package.json](../projects/package.json). Use pnpm 12 without Corepack. Update the pin deliberately, regenerate the lockfile with that version and verify a frozen install
- Shared versions: The `catalog` in the [workspace configuration](../projects/pnpm-workspace.yaml) pins `@neontechspace/fluxerly`, Convex, Effect and TypeScript once, and every package that uses them names `catalog:`. The SDK is shared so contracts, backend, website and bot stay aligned across `/core`, `/edge` and the Node subpaths, Convex must match because both sides of the bot's function calls and the website's come from it, Effect because each side decodes with the schema values the contracts build, and TypeScript because the Effect typecheck needs an `@effect/tsgo` release that supports the version every package checks with. Keep Effect within the SDK's `effect` peer range, currently `^4.1.2`, and recheck it on every SDK upgrade
- Bot: The [bot manifest](../projects/bot/package.json) pins Node type declarations, and takes `@neontechspace/fluxerly`, Effect, TypeScript and the Convex client from the catalog
- Backend: The [backend manifest](../projects/backend/package.json) pins `convex-test` and Node type declarations, and takes `@neontechspace/fluxerly`, Convex, Effect and TypeScript from the catalog
- Contracts: The [contracts manifest](../projects/contracts/package.json) takes `@neontechspace/fluxerly`, Effect and TypeScript from the catalog
- `@effect/tsgo` must support the pinned TypeScript version. Its release notes list the versions each release supports
- Website: The [web manifest](../projects/web/package.json) pins every other website dependency and takes `@neontechspace/fluxerly`, its Convex client and TypeScript from the catalog
- Public site: The [site manifest](../projects/site/package.json) pins Astro, its Markdown package and Pagefind
- Workspace tools: The [workspace manifest](../projects/package.json) pins Prettier, which formats every package, `@effect/tsgo`, which the Effect typecheck runs, and Oxlint with `oxlint-tsgolint`, which the lint runs. `oxlint-tsgolint` must support the pinned TypeScript version
- Add a dependency only when code uses it, and keep project-specific dependencies in their project rather than the workspace root

## Build and check constraints

Test, typecheck, build, code generation and challenge evaluation scripts run through the [heavy-task gate](../projects/scripts/heavy.mjs).
It lets half as many of them run at once as the machine has logical threads, between one and four, across all terminals, and queues the rest.
`NEONFLUX_HEAVY_SLOTS` overrides the limit, CI runs use every thread and nested scripts reuse the slot they already hold.
The gate passes each argument to its command unchanged, and `--shell` runs one command line through the shell instead. On POSIX the command runs in its own process group, so stopping the gate stops every process the command started before the slot is freed. A slot held by a run that crashed or was killed frees itself, so no manual cleanup is needed.
Gated TypeScript compiles, Oxlint and Node's test runner scale their threads and file workers from host parallelism through [workers.mjs](../projects/scripts/workers.mjs) so multi-core hosts finish faster while parallel terminals stay bounded. `NEONFLUX_TEST_CONCURRENCY`, `NEONFLUX_LINT_THREADS` and `NEONFLUX_TSC_THREADS` override the defaults, and [check.mjs](../projects/scripts/check.mjs) schedules every workspace check in one dependency-aware DAG within the host CPU budget, overlapping builds, incremental typechecks, sharded test suites, lint and formatting without phase barriers. Package typechecks and the bot build keep incremental TypeScript build info in `node_modules/.cache/tsc/` and `bot/dist/.tsbuildinfo`

Prettier formats the workspace with the settings in [projects/.prettierrc.json](../projects/.prettierrc.json): 120 characters a line, four spaces, LF line endings and no semicolons. `pnpm run format` rewrites files and `pnpm run format:check` checks them, both using Prettier's `--cache --cache-strategy metadata` so unchanged files skip re-parsing. Prettier reads only the workspace's own `.gitignore`, so [projects/.prettierignore](../projects/.prettierignore) adds the generated files git tracks and the files the package `.gitignore` files list, such as the website's build output

`pnpm run lint` runs Oxlint over every package with the settings in [projects/.oxlintrc.json](../projects/.oxlintrc.json) in parallel with the repository's own scans. Oxlint checks types through `oxlint-tsgolint` with each file's nearest `tsconfig.json`. Its correctness rules, unhandled and misused promises and switches that miss a union member without a default are errors, and every finding fails the lint, so nothing is left as a warning. Package boundaries are lint rules too: the bot never imports backend or website code, the website takes backend types only from the two types-only contract files and imports only the edge-safe `@neontechspace/fluxerly/core` and `/edge` SDK subpaths, Convex functions never import bot or website code and allow only `@neontechspace/fluxerly/core` and `/edge`, and contracts import only Effect, `@neontechspace/fluxerly/core` and each other, never in a cycle. Tests may cross these boundaries. An explicit `any` or a `@ts-` comment in source needs an `oxlint-disable` comment that gives its reason. [lint.mjs](../projects/scripts/lint.mjs) runs through the heavy-task gate with its scaled thread budget applied to both Oxlint's `--threads` and `GOMAXPROCS` for the Go type checker. [em-dashes.mjs](../projects/scripts/em-dashes.mjs) fails on any em dash in a tracked or new text file of the repository, [doc-links.mjs](../projects/scripts/doc-links.mjs) on a Markdown link to a missing file or heading, and [repository-guide.mjs](../projects/scripts/repository-guide.mjs) on a bot or backend source file that the repository guide neither links nor names by a feature prefix. Each fails when it finds nothing to check, so a broken scan cannot pass. The tests next to these scripts plant a violation and expect the failure

Web source checking is strict, with `skipLibCheck` in the web package only, for Nitro's optional provider declarations

Typechecks of the bot, backend and contracts also report the Effect language service's diagnostics, which each package turns on as a plugin in its `tsconfig.json`. `@effect/tsgo` ships a TypeScript 7 build with those rules, and their typecheck scripts run it through [effect-tsc.mjs](../projects/scripts/effect-tsc.mjs) instead of `tsc`. Nothing in `node_modules` is changed, so `tsc` stays the plain TypeScript the bot's build and the website use. Effect errors and warnings fail a typecheck, and the `schemaNumber` rule is raised to a warning, so schemas keep to finite numbers. Editors show the Effect diagnostics, suggestions included, only after `pnpm --filter @neonflux/contracts exec effect-tsgo patch --typescript` in `projects/` puts the Effect build in place of the workspace's TypeScript binary. The same command with `unpatch` restores the original

## Delivery

Both runtime images upgrade installed Debian packages from signed repositories. CI rebuilds the runtime stage on each image build so a cached layer cannot skip newer security fixes.
Everything that depends only on the manifests and the lockfile sits in earlier stages, which the build cache keeps. The bot's packages are one such layer, so a build uploads, and an update downloads, only the system packages and the compiled code

- Container images: [projects/bot/Dockerfile](../projects/bot/Dockerfile) builds `ghcr.io/neontechspace/neonflux-bot` (with the [shared contracts](#shared-contracts) compiled to JavaScript) and [projects/web/Dockerfile](../projects/web/Dockerfile) builds `ghcr.io/neontechspace/neonflux-dashboard` (Nitro `node-server` output), published through [images.yml](../.github/workflows/images.yml)
- Dashboard hosting: Cloudflare Workers (`build:cloudflare` with optional `CLOUDFLARE_WORKER_NAME` for staging and production Workers), GHCR container image, or source-checkout Node server behind HTTPS
- Public site hosting: [site.yml](../.github/workflows/site.yml) builds and deploys `projects/site/` independently to Cloudflare Workers Static Assets using [wrangler.jsonc](../projects/site/wrangler.jsonc)
