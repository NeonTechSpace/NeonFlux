<h1 align="center">NeonFlux</h1>

<p align="center">
  <strong>The open-source Fluxer bot that answers to you, from source code to server</strong>
</p>

<p align="center">
  <a href="https://neonflux.neontechspace.com/">Website</a> · <a href="https://neonflux.neontechspace.com/features/">Features</a> · <a href="https://neonflux.neontechspace.com/docs/">Setup guides</a>
</p>

<p align="center">
  Built with TypeScript 7 and Fluxerly's native Effect API, backed by Convex (chosen for its best-in-class live-sync UX and self-hostable FSL-1.1-Apache-2.0 backend, converting to Apache 2.0 after two years), with a reactive configuration dashboard, single-server defaults, multi-server mode and GHCR container images for self-hosting
</p>

<p align="center">
  <a href="https://github.com/NeonTechSpace/NeonFlux/issues"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/issues/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Issues&amp;labelColor=111827&amp;color=9333ea&amp;logo=github&amp;mode=dark"><img src="https://shieldcn.dev/github/issues/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Issues&amp;labelColor=111827&amp;color=9333ea&amp;logo=github&amp;mode=light" alt="Open GitHub issues"></picture></a>
  <a href="https://github.com/NeonTechSpace/NeonFlux/pulls"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/prs/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=PRs&amp;labelColor=111827&amp;color=6366f1&amp;logo=github&amp;mode=dark"><img src="https://shieldcn.dev/github/prs/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=PRs&amp;labelColor=111827&amp;color=6366f1&amp;logo=github&amp;mode=light" alt="Open GitHub pull requests"></picture></a>
  <a href="https://github.com/NeonTechSpace/NeonFlux/forks"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/forks/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Forks&amp;labelColor=111827&amp;color=2563eb&amp;logo=github&amp;mode=dark"><img src="https://shieldcn.dev/github/forks/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Forks&amp;labelColor=111827&amp;color=2563eb&amp;logo=github&amp;mode=light" alt="GitHub forks"></picture></a>
  <a href="https://github.com/NeonTechSpace/NeonFlux/stargazers"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/stars/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Stars&amp;labelColor=111827&amp;color=9a6700&amp;labelTextColor=ffffff&amp;valueColor=ffffff&amp;logo=github&amp;mode=dark"><img src="https://shieldcn.dev/github/stars/NeonTechSpace/NeonFlux.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Stars&amp;labelColor=111827&amp;color=9a6700&amp;labelTextColor=ffffff&amp;valueColor=ffffff&amp;logo=github&amp;mode=light" alt="GitHub stars"></picture></a>
</p>

<p align="center">
  <a href="https://ossinsight.io/analyze/NeonTechSpace/NeonFlux#overview"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/OSS%20Insight-Analytics-0891b2.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=OSS%20Insight&amp;labelColor=111827&amp;color=0891b2&amp;logo=github&amp;mode=dark"><img src="https://shieldcn.dev/badge/OSS%20Insight-Analytics-0891b2.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=OSS%20Insight&amp;labelColor=111827&amp;color=0891b2&amp;logo=github&amp;mode=light" alt="OSS Insight: Repository analytics"></picture></a>
  <a href="https://fluxer.gg/3mLzbf87"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/Fluxer-Join%20NeonSpace-0891b2.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Fluxer&amp;labelColor=111827&amp;color=0891b2&amp;logo=fluxer&amp;mode=dark"><img src="https://shieldcn.dev/badge/Fluxer-Join%20NeonSpace-0891b2.svg?variant=branded&amp;split=true&amp;size=sm&amp;label=Fluxer&amp;labelColor=111827&amp;color=0891b2&amp;logo=fluxer&amp;mode=light" alt="Join NeonSpace, the community on Fluxer"></picture></a>
</p>

## Documentation

- [Self-hosting guide](SELF_HOSTING.md): Beginner route chooser, Docker Compose, Portainer, managed cloud, source checkout and operator reference
- [Self-hosting with Docker Compose](../projects/site/content/docs/nightly/self-hosting/docker-compose.md): Full self-hosting walkthrough with published GHCR images and self-hosted Convex
- [Self-hosting with Portainer](../projects/site/content/docs/nightly/self-hosting/portainer.md): Browser-managed full self-hosting walkthrough with Portainer Stacks
- [Managed cloud hosting](../projects/site/content/docs/nightly/self-hosting/managed-cloud.md): Hosted setup walkthrough with Convex Cloud, Railway and Cloudflare Workers
- [Run and develop the bot](BOT.md): Setup, commands and limits for each feature, and multi-server mode
- [Configure the backend](BACKEND.md): Convex setup, stored data, retention and the bot's backend functions
- [Run the dashboard](WEB.md): Fluxer sign-in, server settings and web verification
- [Server export format](EXPORT.md): The fields of the readable JSON export that other bots can load
- [Visual check](CAPTCHA.md): How the spark and its whirl work, what the page learns, how the check was evaluated and its limits
- [Technology choices](TECHNOLOGY.md): Selected stack, Epoch Semantic Versioning, version ownership and delivery
- [Releasing](RELEASING.md): Epoch SemVer release channels, GHCR container image tags and public docs snapshots
- [Repository guide](REPOSITORY.md): File ownership and workspace setup
- [Contributing](CONTRIBUTING.md): Contribution policy, model disclosure rules, checks, documentation style and feature registration
- [Contribution administration](CONTRIBUTIONS.md): Maintainer guide for permissions, vouches and moderation workflows
- [Security policy](SECURITY.md): How to report a vulnerability privately
- [Fluxerly.js](https://github.com/NeonTechSpace/Fluxerly.js) powers the bot. Its guide shows how to [check channel permissions](https://fluxerly.neontechspace.com/docs/guilds-and-permissions/#check-permissions-using-available-data) before changing settings

## Community

NeonFlux runs on [NeonSpace](https://fluxer.gg/3mLzbf87), its home on Fluxer. Try it there before setting one up, and ask when something is unclear

## Repository activity

![NeonFlux repository activity](https://repobeats.axiom.co/api/embed/e3edc5120bc08fcd5177b05fd83892c65b05a740.svg "Repobeats analytics image")

<p align="center">
  <a href="https://github.com/NeonTechSpace/NeonFlux/stargazers">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/chart/github/stars/NeonTechSpace/NeonFlux.svg?theme=violet&amp;mode=dark&amp;width=800&amp;height=240&amp;title=Star%20history&amp;bg=0d1117&amp;yTicks=3&amp;xTicks=3&amp;logo=false">
      <img src="https://shieldcn.dev/chart/github/stars/NeonTechSpace/NeonFlux.svg?theme=violet&amp;mode=light&amp;width=800&amp;height=240&amp;title=Star%20history&amp;bg=ffffff&amp;yTicks=3&amp;xTicks=3&amp;logo=false" alt="NeonFlux star history" width="800">
    </picture>
  </a>
</p>

Licensed under [Apache-2.0](../LICENSE)
