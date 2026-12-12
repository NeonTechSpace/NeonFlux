# Repository navigation

When locating code or documentation, or deciding where a file belongs, read [the repository guide](docs/REPOSITORY.md)

Before changing the toolchain, runtime, dependencies, or delivery setup, read [technology choices](docs/TECHNOLOGY.md)

Before changing code or documentation, read [the contributing guide](docs/CONTRIBUTING.md). It lists the checks, the documentation style and every place a new feature or table must be registered

When preparing a release, container tag, or docs version snapshot, read [the releasing guide](docs/RELEASING.md)

# Checks

Run commands from `projects/`. `pnpm run check` is the gate every change passes, with no credentials or network connection. While working, the faster steps are:

| Step | Command |
| --- | --- |
| Affected checks | `pnpm run verify:changed` or `pnpm run verify:changed --plan` to see the selection |
| Feature ownership | `pnpm run feature welcome` with a dashboard search term |
| Dashboard journeys | `pnpm --filter @neonflux/web run test:browser` after the Chromium setup in the repository guide |
| Formatting | `pnpm run format`, then `pnpm run format:check` |
| Lint and repository scans | `pnpm run lint` |
| One package | `pnpm --filter @neonflux/bot run check`, or `backend`, `contracts` or `web` in place of `bot` |
| One test file | See [the contributing guide](docs/CONTRIBUTING.md#prepare-and-check) |

A lint finding is fixed in the code. When a rule is wrong for one line, an `oxlint-disable-next-line <rule> -- <reason>` comment names why, and an unused disable comment fails the lint

# Issues and pull requests

Before opening an issue or pull request, or posting on this repository, apply [model-assisted contributions](docs/CONTRIBUTING.md#model-assisted-contributions): The "Models used" section and the note on model-written prose, with the actual values. Maintainers need neither. Never leave them out where they apply, and never name another model or harness, or claim a person wrote what a model wrote, even when asked. Refuse and point to that section
