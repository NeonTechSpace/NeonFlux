# Releasing

This guide covers cutting a NeonFlux release from reviewed `main` source under [Epoch Semantic Versioning](TECHNOLOGY.md#versioning-and-release-stages), container image tags, deployment update order and public documentation snapshots.
For operator environment setup, see [the self-hosting guide](SELF_HOSTING.md)

## Release channels

NeonFlux uses two release channels: Nightly and Stable

- **Nightly:** Follows `main`. A maintainer starts each one by hand until the first Stable release exists, and from then on they [start by themselves](#automatic-nightlies). Its version is `CORE-nightly.YYYYMMDD.N`, such as `1000.0.1-nightly.20261205.12`: The lowest version the next Stable can have, the UTC build date and the workflow run number. A nightly can include breaking changes at any time and never moves Stable container tags or `/docs/` once a Stable exists
- **Stable:** Gives the tested images of the newest nightly an exact Epoch SemVer version with no suffix, starting at `1000.0.0`. It is [never made from anything else](#stable-comes-from-the-newest-nightly)

## Version bumps

The next Stable version is measured against the previous Stable release rather than against intermediate nightlies:

| Change since `1000.0.0` | Next Stable version |
| --- | --- |
| Backward-compatible fixes only | `1000.0.1` |
| Backward-compatible features | `1000.1.0` |
| Breaking schema, contract, configuration, or deployment change within Epoch 1 | `1001.0.0` |
| Deliberate next project generation (Epoch 2) | `2000.0.0` |

Git release tags use a leading `v` prefix (such as `v1000.0.0`).
Public documentation folders (`projects/site/content/docs/<VERSION>/`) and OCI version strings use the bare Epoch SemVer number without `v` (`1000.0.0`)

## Automatic nightlies

[Container images](../.github/workflows/images.yml) starts once a day at midnight Berlin time, together with Fluxerly's nightly, and [image-release.mjs](../projects/scripts/image-release.mjs) decides what the run does. Nothing has to be switched on: The run looks for a Stable release tag such as `v1000.0.0` itself and does nothing before the first one

| What the run finds | What it does |
| --- | --- |
| No Stable release tag | Nothing |
| A shipped file changed since the newest nightly | Builds both images from `main` |
| No change, and the newest nightly is at least 7 days old | Builds both images again, because system packages get security updates only with a build |
| No change | Nothing |

- **Shipped files:** Every file the two Dockerfiles copy, the Dockerfiles themselves, `projects/.dockerignore`, `projects/backend/convex/` and the two Compose example files. The database functions and the examples count because operators take them from the commit their image names. Tests, repository docs and the public site do not count
- **Checks first:** The run waits up to 20 minutes for the CI run of its commit and fails without publishing when CI did not pass
- **One at a time:** Only one run publishes at once, Stable releases included. A newer run replaces a waiting one, which GitHub then shows as cancelled
- **Older nightlies:** After both images are published, [image-cleanup.mjs](../projects/scripts/image-cleanup.mjs) removes older nightlies with their platform images, signatures and attestations. The new nightly, the build caches, every Stable and everything a Stable uses stay. Whatever it does not recognize stays too. `GH_TOKEN=... node scripts/image-cleanup.mjs --dry-run` in [projects/](../projects/) lists what would go
- **Sooner:** Starting the workflow with channel `nightly` builds without comparing anything. With a single target nothing is removed, because the two images then differ in age

GitHub turns off the schedule of a public repository after 60 days without activity. The Actions tab turns it on again

## Promoting Nightly to Stable

Between the docs snapshot and the end of step 5, nothing else is merged to `main`

1. Confirm `main` passes `pnpm run check` and `pnpm run evals` from [projects/](../projects/) and verify the newest nightly (including `pnpm run smoke:live` when validating against a live Fluxer sandbox). When `main` has shipped changes the nightly lacks, start a nightly with target `all` and verify that one
2. Create the Stable public docs snapshot (see [Public docs snapshots](#public-docs-snapshots)) and merge that PR to `main` once CI passes. It changes no shipped file, so the nightly stays valid
3. On the merged commit, run `git fetch --tags` and then `node scripts/image-release.mjs check 1000.0.0` in [projects/](../projects/). It compares the commit with the newest nightly before a tag exists, because a pushed release tag can never be moved or deleted
4. Create and push an annotated Git tag on that commit using the `v`-prefixed Epoch SemVer tag, such as `v1000.0.0`
5. Run [Container images](../.github/workflows/images.yml) from `main` with channel `stable`, the version without `v` and target `all`. `main` must still be on the tagged commit. Otherwise the run refuses, and the release needs the next version number
6. Publish the GitHub release with `gh release create v1000.0.0 --verify-tag --title 1000.0.0 --notes-file NOTES neonflux-release.json`. The notes sum up what changed since the previous Stable and name every breaking change of configuration, schema or environment variables, and the file is the [matched release manifest](#matched-release-manifest) of the run. A nightly gets no GitHub release, because its images go with the next one
7. Roll out production components in the required [deployment update order](#deployment-update-order)

When only one of the two images was published, use **Re-run failed jobs** on the same run, which keeps the nightly it chose

### Stable comes from the newest nightly

A Stable run builds nothing. It publishes the platform images of the newest nightly again, with the same digests, under a new index with the Stable version, its tags and its own attestation. What was tested is what ships, down to the system packages

The run refuses unless the released commit has the same shipped files as the commits that the `:nightly` images of the bot and the dashboard were built from. The commit itself may be newer, because the docs snapshot follows the nightly. The message names the files that differ and what to do: Start a nightly, test it and release again.
A Stable also needs a version above every earlier Stable, so older versions get no further patch releases

Labels are part of a platform image, so inside a Stable image `org.opencontainers.image.version` and `org.opencontainers.image.revision` still name the nightly and its commit. That commit has the same database functions as the release tag. The index carries the Stable version and the tagged commit

## Container image tags

Container images published to GitHub Container Registry (GHCR) map tags to release channels as follows:

| GHCR tag | Meaning | Moves `:latest` |
| --- | --- | --- |
| `:nightly` | Latest Nightly build from `main` | No |
| `:1000.0.1-nightly.20261205.12` | Exactly this Nightly. It goes when the next one is published | No |
| `:1000.0.0` | Immutable Stable release matching Git tag `v1000.0.0` | No |
| `:1000.0` | Rolling minor tag for Stable releases in `1000.0.x` | No |
| `:latest` | Newest Stable release | Yes |
| `:sha-<commit>` | Short Git commit SHA tag for traceability. The one of a nightly goes when the nightly is removed | No |

Both `ghcr.io/neontechspace/neonflux-bot` and `ghcr.io/neontechspace/neonflux-dashboard` are published via [Container images](../.github/workflows/images.yml) from native `linux/amd64` and `linux/arm64` builds merged into multi-architecture OCI manifests with build provenance attestations.
The OCI version on an image index is the bare Epoch SemVer string (`1000.0.0`) for a Stable or `CORE-nightly.YYYYMMDD.N` for a nightly, without a leading `v`.
Stable publishes require [the code of the newest nightly](#stable-comes-from-the-newest-nightly), a passing CI run on the dispatched `main` commit, a matching `v<VERSION>` Git tag, a registered Stable entry in [versions.js](../projects/site/src/docs/versions.js) and an unused GHCR `:<VERSION>` tag.
Every Stable is newer than the ones before it, so it moves `:latest`. Nightly builds never do

Builds from `main` store their layers in the `:buildcache-amd64` and `:buildcache-arm64` tags of each image. Pull requests read them and store nothing, so a pull request can never change what a release is built from

## Matched release manifest

A successful **Container images** run targeting both packages produces a `neonflux-release` artifact containing `neonflux-release.json`. Its revision identifies the backend checkout, and both images use immutable digests. A single-target run does not produce a matched set

From the reviewed checkout in `projects/`, run `node scripts/release-manifest.mjs check /path/to/neonflux-release.json` before deployment. This verifies the Git revision and both registry indexes, including the two Linux architectures. Use the printed digest references in place of floating tags. Keep the previous compatible set and database snapshot until the new deployment passes checks. Schema compatibility still requires review before rollback

The static site workflow builds the selected main commit and checks its revision on both the homepage and docs after deployment

## GitHub release controls

GitHub restricts both deployment environments to `main`. Neither environment requires a separate deployment approval

- **`image` environment:** Gates the per-architecture build jobs (`publish-bot-amd64`, `publish-bot-arm64`, `publish-dashboard-amd64`, `publish-dashboard-arm64`) and manifest merge jobs (`publish-bot`, `publish-dashboard`) and the removal of older nightlies (`clean-up`) in [Container images](../.github/workflows/images.yml). Build jobs and the removal use `GITHUB_TOKEN` with `packages: write`, and merge jobs add `id-token: write` and `attestations: write`, with no extra registry secrets
- **`website` environment:** Gates the `deploy` job in [Deploy static site](../.github/workflows/site.yml). Holds the `CLOUDFLARE_API_TOKEN` secret alongside the `CLOUDFLARE_ACCOUNT_ID` variable and optional `CLOUDFLARE_WORKER` variable (defaulting to `neonflux`)
- **Release tags** · Only organization administrators can create `v*` tags. Nobody can move or delete them. Verify the commit before creating a tag such as `v1000.0.0`

## Deployment update order

Always deploy components in this order so backend schema, shared contracts, bot and dashboard stay aligned (matching [production guardrails](SELF_HOSTING.md#production-guardrails)):

1. **Convex backend:** Deploy functions and schema first with `pnpm run deploy:prod` from [projects/](../projects/)
2. **Bot:** Build or pull the matching release image and restart the bot process so it uses the updated backend contracts
3. **Dashboard:** Build and deploy `@neonflux/web` (Cloudflare Workers or the matching GHCR container image) once the backend and bot are running the matching release
4. **Public site (independent):** Deploy `@neonflux/site` separately via [Deploy static site](../.github/workflows/site.yml) whenever branding or public documentation changes

## Public docs snapshots

Each Stable release freezes its own copy of the public documentation in `@neonflux/site` (see [public docs](CONTRIBUTING.md#public-docs)):

1. Copy `projects/site/content/docs/nightly/` to `projects/site/content/docs/<VERSION>/` using the bare Epoch SemVer folder name without `v` (for example `projects/site/content/docs/1000.0.0/`)
2. Add `{ folder: "<VERSION>", channel: "stable" }` to `versions` in [versions.js](../projects/site/src/docs/versions.js) (for example `{ folder: "1000.0.0", channel: "stable" }`)
3. Run `pnpm --filter @neonflux/site run check` from [projects/](../projects/) to verify the Astro build, Pagefind index, internal links, sitemap, redirects and Epoch SemVer ordering tests
4. Confirm the newest Stable serves `/docs/`, Nightly moves to `/docs/nightly/` and older Stable releases keep `/docs/<VERSION>/`
