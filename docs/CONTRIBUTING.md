# Contributing

**Come say hi first:** Contributions have a better chance when the maintainers already know who is behind them. A good place for that is [NeonSpace](https://fluxer.gg/3mLzbf87), the project's Fluxer server. Talking an idea through there builds trust on both sides and clears up questions before any code is written. Joining is optional, and contributions from outside are welcome too

## Key rules first

- **Get permission before opening a PR:** Without general vouch status, a PR needs a maintainer's permission on an open issue first, plus `Issue: #123` in the PR body
- **PRs must use an allowed model:** Without general vouch status, every PR needs at least one main model. List every main model under `Models used`. Each must appear under `allowedModels` in the [contribution policy](../.github/contribution-policy.json). A model can check how the change affects the rest of the project without writing the code
- **Issues and discussions need no model:** Issues and discussions may be written with no model at all. On an issue without general vouch status, write `None` under `Models used` if no model was used
- **Mark model-written text:** Any text written or aided by a model in a PR, issue, discussion, or comment needs a short note naming the model (maintainers are exempt)
- **Use the right place and a current Stable release:** Post bugs and doc problems in Issues (current major Stable releases only), feature ideas in Ideas discussions, usage questions in Q&A, and security issues privately under [the security policy](SECURITY.md)
- **Spare-time project:** NeonFlux is volunteer work provided as is, with limited review time and no promise to review, fix, or merge a submission

## First contribution

1. Search existing issues, discussions, and docs first
2. Open an issue for a bug or doc problem, or start an Ideas discussion for a new feature
3. Comment on the open issue to ask for permission to work on it, and wait for a maintainer's grant
4. Follow [the repository guide](REPOSITORY.md) to make one focused change, update any required [generated files](#generated-files) and [feature registrations](#adding-a-feature-or-a-table), and run `pnpm run check` (plus `pnpm run evals` when touching detectors) before submitting
5. Open a PR with `Issue: #123` (using the real issue number) and `Models used` filled in, then answer review questions

## Permission to submit a PR

External contributors need either general vouch status or a maintainer's permission for one specific open issue

For issue-specific permission, the grant must name the PR author. Include `Issue: #123` (with the real issue number from this repository) in the PR body and link the grant. Permission given to one person does not transfer to anyone else

General vouch status allows opening PRs, not skipping review or approving new features

Features and intentional behavior changes always need maintainer approval of direction and scope before coding, including for vouched contributors. Start in Ideas discussions and explain the problem, current options, goal, and tradeoffs. Once accepted, the agreed scope goes in an issue and is linked in the PR. A link, thumbs up, or agreeing a problem exists is not approval to build it

PRs without permission close automatically with an explanation. After receiving permission, edit the PR body to add `Issue: #123` and the PR reopens automatically. GitHub cannot reopen a PR whose branch was deleted or force-pushed after closure, so open a new PR in that case

## Model-assisted contributions

Model-assisted work is welcome when the contributor takes full responsibility for the result. Read the entire diff for unintended or unrelated edits, verify the change, and be ready to explain the behavior, design choices, and checks in review

Model output and model reviews do not prove a change is right on their own

### Allowed models

Models listed under `issueOnlyModels` in the [contribution policy](../.github/contribution-policy.json) may help write issues. They must never write or review code, even as subagents

For contributors without general vouch status, the automated check reads the declared main model of each session

- **PRs:** Every main model used to implement or review the change must appear in `allowedModels`. A PR that also lists an issue-only model fails the check
- **Issues:** Reports may use models from `allowedModels` and `issueOnlyModels`. A model used only to file the issue belongs in the issue disclosure alone

**Why PRs need a model:** This project has many moving parts across the bot, backend, shared contracts, dashboard, and public site that depend on each other. Models are better than humans at seeing how all those parts work together. A model does not have to write the code, as long as an allowed model is used to understand the impact of the change and find anything else that needs to change with it

Being on the list makes a model eligible, not right for every task. A maintainer decides whether the model fits the change and may ask for the work to be redone with another allowed model

A model being retired can stay accepted until the `allowedUntil` date in the list, so work already in progress is not cut off

### Disclose models used

Without general vouch status, every PR and issue needs a `Models used` section with one line per main model:

```text
- Model: (model id) | Harness: (harness)
```

Use the exact model version and the harness that ran it. Do not list subagents

- **PRs:** List every main model used for the change. At least one is required. Do not write `None`
- **Issues and discussions:** May be submitted without a model. On an issue, write `None` under `Models used` if no model was used

Vouched contributors and maintainers may include the section but do not have to

A PR or issue from a contributor without general vouch status closes automatically when the section is missing, badly formatted, says `None` on a PR, or names a model unavailable for that type of submission. The closing comment explains what failed. Edit the PR or issue to fix the section, and it reopens automatically

The check reads only what is declared and cannot tell which model actually ran. An inaccurate declaration breaks this policy

### Identify model-written prose

Any model-written text in a PR body, issue body, discussion, comment, or other public post must include a short note with the real values

Text a model wrote on its own:

```markdown
> [!NOTE]
> Sent by (model) on behalf of (username)
```

Text the author edited:

```markdown
> [!NOTE]
> Reviewed by author, aided by (model)
```

If more than one model wrote the text, name each one

Text written entirely by a human needs no note, even when a model posts it. For PRs, this does not remove the `Models used` requirement where it applies

Maintainers do not need the note

## Where to post and supported versions

- **Bugs and doc problems:** Open an issue using the bug report or documentation form
- **Feature ideas:** Open an Ideas discussion
- **Usage questions:** Ask in Q&A discussions
- **Security vulnerabilities:** Report privately through [the security policy](SECURITY.md)

Search existing issues, discussions, and docs before opening a report, and keep each report focused on one problem

### Versions in scope

Public issues cover only Stable releases in the current major (see [versioning and release stages](TECHNOLOGY.md#versioning-and-release-stages)). Previous majors and all nightly builds are out of scope. Before reporting a bug found on an excluded version, reproduce it on a current Stable release and report that exact version

Doc reports must cover an in-scope version and match the deployed NeonFlux version. Security reports follow [the security policy](SECURITY.md)

## Preparing a PR

### Solve one problem per PR

Keep each PR focused on one underlying problem. Include the code, contracts, tests, generated files, and docs needed for that change. Put unrelated fixes, cleanup, or optional refactoring in separate PRs

Focused bug fixes, reliability fixes, speed improvements, and needed maintenance are the most likely to be accepted. Unsolicited features, opinionated rewrites, and unrelated cleanup are not

### Explain the change clearly

Use the PR template. Explain the problem, the resulting behavior, why this approach fits, and any key design choices or open questions without narrating every file

Call out changes to commands, contracts, Convex schema, environment variables, defaults, or observable behavior. Update matching [generated files](#generated-files), [registrations](#adding-a-feature-or-a-table), contributor guides, and [public docs](#public-docs)

Setup, code layout, and check commands live in [the repository guide](REPOSITORY.md). Shared workspace commands run from [projects/](../projects/) using the pinned Node.js and pnpm versions. Follow [the documentation style](#documentation-style) when changing docs

### Show real verification

Describe the tests or manual checks actually run and what they showed. A checked box or "tests pass" alone is not enough

For a bug fix, add a deterministic regression test that fails without the fix and passes with it where feasible, or explain why it is not possible. Timing, machine speed, test order, and shared state must not change test outcomes

Run `pnpm run check` from [projects/](../projects/) (and `pnpm run evals` when touching detectors, as [detector evals](#detector-evals) describes). Distinguish offline tests from checks against a live Fluxer or Convex instance, and list any checks that could not run, why they were blocked, and what remains unverified

For visual changes to the dashboard, verification flow, or public site, upload clear before/after screenshots (or a short recording when motion or timing matters) to GitHub rather than committing PR-only assets. Remove all tokens, keys, archives, credentials, and private member data from code, logs, and uploads

## Community standards and review

Respectful, constructive contributions are welcome. The following are not:

- Demanding features, fixes, or replies
- Rude, dismissive, or condescending language
- Treating maintainers like paid support
- Shaming anyone for mistakes or decisions

Maintainers may hide comments, lock threads, or block accounts for this behavior without warning

Permission to open a PR does not promise review or merging. A PR may be declined, deferred, or sent back for a smaller scope or better proof

If a PR is closed for missing permission, scope, proof, or model info, fix that reason before asking again. Do not keep reopening it unchanged

Maintainers can find access and command guides in [contribution administration](CONTRIBUTIONS.md)

This is volunteer work. Be patient during review

## Prepare and check

Prepare the toolchain as [the repository guide](REPOSITORY.md#prepare-the-toolchain) describes, then run the aggregate check from `projects/` before a pull request is opened

```sh
pnpm run check
```

The check needs no credentials or network connection. `pnpm run format` fixes the formatting it reports

To run one test file, run its package's runner from that package's folder, such as `projects/bot/`

| Package | Command |
| --- | --- |
| Bot and backend | `node ../scripts/heavy.mjs node --test tests/<file>.test.ts` |
| Website | `node ../scripts/heavy.mjs node ../scripts/run-tests.mjs --tsx tests/<file>.test.ts` |

Website tests run through [run-tests.mjs](../projects/scripts/run-tests.mjs) and never through `tsx` directly. It loads [assert-elements.mjs](../projects/web/tests/assert-elements.mjs), without which a failed comparison of two page elements prints React's whole tree until the computer has no memory left. It also limits the memory of each test process and ends a batch without a result after five minutes

Add `--test-name-pattern="<part of the name>"` after `--test`, or after `--tsx` for the website, to run one test of a file.
`bot/tests/main.test.ts` starts the built bot from `bot/dist/`, so run `pnpm run build` in `projects/bot/` first.
The [heavy-task gate](TECHNOLOGY.md#build-and-check-constraints) queues machine-heavy commands so parallel runs do not overload the machine

## Generated files

- `backend/convex/_generated/`: Regenerate it after changing the backend schema or a function interface, with `pnpm --filter @neonflux/backend run codegen --typecheck disable` against a configured development deployment, as [the backend guide](BACKEND.md#checks) describes. Adding a function to an existing module needs no codegen, while a new module does
- `web/src/routeTree.gen.ts`: The website build regenerates it, so run `pnpm --filter @neonflux/web run build` after adding, renaming or removing a route
- `pnpm-lock.yaml`: Change dependencies through pnpm and verify a frozen install, as [the repository guide](REPOSITORY.md#generated-and-local-files) describes

Commit generated files together with the change that needs them

## Documentation style

- Describe only behavior that works today, and mark unbuilt work as planned
- Use plain, concrete words and the names the code and the interface use
- Use impersonal wording that never addresses the reader, except in a tagline
- Use no em dashes, no semicolons in prose and no final period at the end of a paragraph, list item or table cell
- Link to other guides with repository-relative links instead of copying their content
- Never put tokens, keys, archives or member data in documentation, examples or tests. Use clearly synthetic values

## Detector evals

`pnpm run evals` scores the deceptive link judge, the lookalike name check, the alt-account guard, the typo hints, which feed posts go out, anti-nuke and board visibility against the labeled cases in [projects/evals/](../projects/evals/) and prints what each catches and wrongly flags, per family. The cases are synthesized from common phishing, impersonation and typing mistakes, not taken from real servers. `evals/baseline.json` lists the cases each detector fails today, and `pnpm run check` fails when a case outside that list starts to fail. After an improvement, `node scripts/evals.mjs --update` tightens the baseline

The `board-visibility` detector scores `boardMayRepost`, which decides whether a board may repost from a channel from its roles and permission overwrites. A wrong repost shows a private message, so a false `repost` costs more than a missed one

The `anti-nuke` and `lockdown` detectors read the same cases in `evals/anti-nuke/`, which label whether a careful moderator wants the account stopped and whether freezing the server is also needed. `lockdown` names that folder in its `folder` field, and `baseline.json` lists each detector on its own

To tune a detector, work only from `train.json`. A false positive costs more than a miss, since a flagged link is usually deleted, so never trade a new false positive for a catch. The `holdout.json` sets scored the last tuning round and now only guard against regressions, so a new round needs new held-out cases, written by someone other than the person tuning and scored once at the end

## Public docs

The public docs live in `projects/site/content/docs/<version>/`. `nightly/` is the version being written. Its pages are for server staff and people hosting NeonFlux, while `docs/` stays for contributors and describes every detail

- A guide serves someone who has never set up a bot and someone who wants every detail, in that order. It opens with one or two sentences on what the feature does and whether it starts off, then **Set it up** with the shortest way that works, then **Example**. Options, `How it works`, `Commands` and `Limits` follow. [welcome.md](../projects/site/content/docs/nightly/features/welcome.md) is the model
- **Set it up** has one to four steps a way, each with one thing to do and what shows afterwards. Its first steps use no placeholder in angle brackets, no word that needs explaining and no option. Whatever can wait stands further down
- Two headings `On the dashboard` and `In chat`, one after the other, become one choice, and the page remembers it for every guide. Commands in numbered steps can be copied with one press, so write each one complete and working
- Add a page as a Markdown file with `title` and `description` in its frontmatter, and list it in that version's `meta.json`. The build fails when a page and the list disagree. `searchTitle` is what a search result shows where the title alone says too little, such as `Set up tickets on Fluxer`, and `navTitle` a shorter name for the sidebar
- Link another page by its file, such as `./tickets.md#commands`. The build turns that into an address that works in every version, and `pnpm run lint` checks the file and heading exist
- Mark anything not built with a line that starts `> **Planned:**`
- A table of sentences or long commands becomes a list of entries when built, and a code block past 28 lines opens with a button, so neither needs special writing
- After changing a Markdown step in `astro.config.mjs` or `src/docs/`, delete `projects/site/node_modules/.astro/data-store.json` and build again, because Astro keeps pages it already rendered

To add a Stable version, copy `nightly/` to a folder named for the Epoch SemVer version, such as `1000.0.0/`, and add `{ folder: "1000.0.0", channel: "stable" }` to `versions` in `projects/site/src/docs/versions.js`. The newest Stable then takes `/docs/`, Nightly moves to `/docs/nightly/` and older Stable versions stay at their own address, and the version menu appears

## Adding a feature or a table

A new feature or backend table usually has to be registered in several places. Each line names what catches a missing entry, and a line without a check depends on review

| Registration | Where | What catches a missing entry |
| --- | --- | --- |
| Per-server rows removed when a server's data is purged | `PURGE_INDEXES` in `backend/convex/installationsPurge.ts` | The typecheck, through its `satisfies` clause, and `backend/tests/installations-purge.test.ts` |
| Member data for access and erasure requests | An entry in `MEMBER_DATA` in `backend/convex/memberData.ts` with a `by_member_data` index on the member field and `serverId`, or a stated exemption in `MEMBER_DATA_EXEMPT` | `backend/tests/member-data.test.ts` |
| Bot functions | `BOT_FUNCTIONS` in `contracts/src/service.ts` and the export in `backend/convex/botService.ts` | `backend/tests/bot-service.test.ts` |
| Bot request paths | `backendRoutes` in `bot/src/backend-routes.ts` | `bot/tests/backend-http.test.ts` |
| Request body limits | The limit argument of `botQuery` and `botMutation` in `backend/convex/botService.ts` | The typecheck requires a limit, and no test checks its value |
| Retention of expiring rows | `RETENTION_PASSES` in `backend/convex/retention.ts`, or a stated exemption in `RETENTION_EXEMPT` in `backend/tests/retention.test.ts` | `backend/tests/retention.test.ts`, which treats a table as expiring when an index is named for expiry, cleanup or history or a field holds an expiry time, and fails when no pass reads it |
| Background work | `WORK_SOURCES` in `backend/convex/workDispatch.ts` | `backend/tests/work-dispatch.test.ts`, whose tests check each worker kind and the dashboard passes |
| Help pages and reserved command names | The command table in `bot/src/help.ts` | `bot/tests/help.test.ts` |
| Short moderation words, such as `!ban` | `MODERATION_WORDS` in `contracts/src/responses.ts` and `wordForms` in `bot/src/moderation-command.ts` | The typecheck, since every word needs a form, and `bot/tests/moderation-words.test.ts` |
| Setup and overview states | `backend/convex/setupCheck.ts` and `bot/src/setup-check.ts` | `backend/tests/setup-check.test.ts` and `bot/tests/setup-check.test.ts` |
| Recovery inbox sources | `RecoverySource` in `contracts/src/setup.ts` and `backend/convex/recovery.ts` | `backend/tests/recovery.test.ts`, which fails until its scenario shows every source, and the bot typecheck, through `areas` in `bot/src/setup-check.ts` |
| Backends in backend tests | `convexBackend` in `backend/tests/convex-backend.ts` | `backend/tests/document-limits.test.ts`, which refuses a test that imports `convex-test` directly. After each test the scan fails when a stored document is over 1 MiB or an array holds more than 8,192 values |
| Audit change summaries | `backend/convex/auditLog.ts` | `backend/tests/audit-log.test.ts`, which covers part of the summaries |
| Readable server export | `FAMILIES` in `backend/convex/serverExport.ts` | `backend/tests/server-export.test.ts` |
| Backup configuration families | The backup snapshot and restore in `backend/convex/backup.ts` | `backend/tests/backup.test.ts` |
| Feature navigation | The feature table in [the repository guide](REPOSITORY.md#find-a-feature), or a link from the guide for a file outside a feature | `pnpm run lint`, through [repository-guide.mjs](../projects/scripts/repository-guide.mjs) |
| Public docs | A page or section in `site/content/docs/nightly/features/`, as [public docs](#public-docs) describes | Review only, since nothing checks that a new feature has a page |
| Public feature pages | An entry in `FE` in `site/src/features.js` with its headline, search title and introduction, its picture in `OBJECTS` in `site/src/pictures.js`, its preview from `node scripts/previews.mjs` in `site/`, and an example in `site/src/components/examples/` and a script of the same name in `site/src/scripts/examples/` | Review only, since a feature need not have a page. `site/tests/home.test.mjs` then checks its picture, example and commands, and `site/tests/seo.test.mjs` its address, heading, preview and docs link |

### How it feels in quick use

People click, react and type several times in a row, and many of them at once. A feature is done when that works too, and a test that does one thing once does not show it:

- **At once:** A page shows a choice right after the click and goes back with the reason when it is refused. A command that takes seconds says first that it started
- **Side by side:** Nothing waits for a request it does not depend on, neither on the page nor in the bot, where one member's request never holds up another's. Reads from Fluxer that belong together go out together, and a burst of requests shares the reads of the server
- **Limits:** A limit stays out of reach of someone who clicks as fast as they can. One that is hit says what to do and when, and loses nothing that was typed
- **No lost work:** Leaving the page, a refusal or an ended sign-in keeps what someone wrote, and a run of several steps goes on
- **Tests:** One test does the action many times in a row or for several members at once, and checks what is shown before the bot answers

Document the feature's usable behavior and limits in [the bot guide](BOT.md), [the backend guide](BACKEND.md) or [the dashboard guide](WEB.md)
