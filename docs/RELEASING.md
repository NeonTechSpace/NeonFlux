# Releasing

This guide covers cutting a NeonFlux release from reviewed `main` source under [Epoch Semantic Versioning](TECHNOLOGY.md#versioning-and-release-stages), container image tags, deployment update order and public documentation snapshots.
For operator environment setup, see [the self-hosting guide](SELF_HOSTING.md)

## Release channels

NeonFlux uses two release channels: Nightly and Stable

- **Nightly:** Follows `main`, but only when a maintainer starts the `Container images` workflow by hand, so its images can be older than `main`, and security updates of their system packages arrive only with such a build. It uses SemVer prerelease versions in the form `CORE-nightly.YYYYMMDD.N` (for example `1000.0.1-nightly.20261205.12`), while Nightly container image OCI labels use `nightly-YYYYMMDD.N` (UTC build date and workflow run number). It can include breaking changes at any time and never moves Stable container tags or `/docs/` once a Stable exists
- **Stable:** Promotes reviewed `main` code already verified on Nightly to an exact Epoch SemVer version with no suffix, starting at `1000.0.0`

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

## Promoting Nightly to Stable

1. Confirm `main` passes `pnpm run check` and `pnpm run evals` from [projects/](../projects/) and verify the candidate on Nightly (including `pnpm run smoke:live` when validating against a live Fluxer sandbox)
2. Create the Stable public docs snapshot (see [Public docs snapshots](#public-docs-snapshots)) and merge that PR to `main` once CI passes
3. Create and push an annotated Git tag on the reviewed `main` commit using the `v`-prefixed Epoch SemVer tag, such as `v1000.0.0`
4. Publish the GitHub release notes summarizing changes since the previous Stable release, calling out any breaking configuration, schema, or environment variable changes
5. Roll out production components in the required [deployment update order](#deployment-update-order)

## Container image tags

Container images published to GitHub Container Registry (GHCR) map tags to release channels as follows:

| GHCR tag | Meaning | Moves `:latest` |
| --- | --- | --- |
| `:nightly` | Latest Nightly build from `main`, started by hand | No |
| `:1000.0.0` | Immutable Stable release matching Git tag `v1000.0.0` | No |
| `:1000.0` | Rolling minor tag for Stable releases in `1000.0.x` | No |
| `:latest` | Newest Stable release | Yes |
| `:sha-<commit>` | Short Git commit SHA tag for traceability | No |

Both `ghcr.io/neontechspace/neonflux-bot` and `ghcr.io/neontechspace/neonflux-dashboard` are published via [Container images](../.github/workflows/images.yml) from native `linux/amd64` and `linux/arm64` builds merged into multi-architecture OCI manifests with build provenance attestations.
Image OCI version labels carry the bare Epoch SemVer string (`1000.0.0`) for Stable builds or `nightly-YYYYMMDD.N` (UTC build date and workflow run number) for Nightly builds, without a leading `v`.
Stable publishes require a passing CI run on the dispatched `main` commit, a matching `v<VERSION>` Git tag, a registered Stable entry in [versions.js](../projects/site/src/docs/versions.js) and an unused GHCR `:<VERSION>` tag.
The `:latest` tag moves only when the released version is strictly newer than every other Stable Git tag, and Nightly builds never move `:latest`

## Matched release manifest

A successful **Container images** run targeting both packages produces a `neonflux-release` artifact containing `neonflux-release.json`. Its revision identifies the backend checkout, and both images use immutable digests. A single-target run does not produce a matched set

From the reviewed checkout in `projects/`, run `node scripts/release-manifest.mjs check /path/to/neonflux-release.json` before deployment. This verifies the Git revision and both registry indexes, including the two Linux architectures. Use the printed digest references in place of floating tags. Keep the previous compatible set and database snapshot until the new deployment passes checks. Schema compatibility still requires review before rollback

The static site workflow builds the selected main commit and checks its revision on both the homepage and docs after deployment

## GitHub release controls

GitHub restricts both deployment environments to `main`. Neither environment requires a separate deployment approval

- **`image` environment:** Gates the per-architecture build jobs (`publish-bot-amd64`, `publish-bot-arm64`, `publish-dashboard-amd64`, `publish-dashboard-arm64`) and manifest merge jobs (`publish-bot`, `publish-dashboard`) in [Container images](../.github/workflows/images.yml). Build jobs use `GITHUB_TOKEN` with `packages: write`, and merge jobs add `id-token: write` and `attestations: write`, with no extra registry secrets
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
