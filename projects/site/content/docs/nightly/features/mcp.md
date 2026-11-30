---
title: MCP access
description: Connect MCP-compatible AI clients to a server's NeonFlux dashboard through scoped, revocable per-server tokens
---

MCP access lets MCP v2 (`2026-07-28`) AI clients inspect and configure NeonFlux directly over stateless Streamable HTTP at `/api/mcp` on the dashboard host, using `server/discover`, `tools/list` and `tools/call` without sharing browser sign-in cookies or bot secrets

## Create a token

Open **Insights → MCP access** in the dashboard for a server you manage

1. Enter a clear label such as `Claude Desktop` or `T3 Code`
2. Choose **Read only** to inspect status and settings, or **Read and configure** to also update allowed bot features
3. Pick an expiry from 7 to 90 days and select **Create MCP token**
4. Copy the token and client JSON right away. NeonFlux stores only a SHA-256 hash and never displays the token again

Each server can keep up to 10 active tokens. Revoking a token in the dashboard blocks new requests and cancels any queued MCP changes immediately

## Available tools

| Tool                      | Access             | What it does                                                                                         |
| ------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `neonflux_get_overview`   | Read               | Returns feature setup states, general settings and allowed or blocked families                       |
| `neonflux_get_health`     | Read               | Returns the latest permission and safety check, with an optional live refresh                        |
| `neonflux_list_families`  | Read               | Lists every configuration family available or blocked over MCP                                       |
| `neonflux_read_config`    | Read               | Reads live settings, current revision and recent jobs for `general`, `roles` or an allowed family    |
| `neonflux_get_audit_log`  | Read               | Reads up to 25 recent audit log entries, excluding private moderation case views                     |
| `neonflux_list_backups`   | Read               | Lists recent backup restore plan metadata                                                            |
| `neonflux_get_job_status` | Read               | Checks whether a queued configuration job is queued, applied, failed or conflicted                   |
| `neonflux_list_channels`  | Read + Messages    | Lists readable channels and active forum or thread posts matching the token's whitelist or blacklist |
| `neonflux_read_messages`  | Read + Messages    | Reads up to 50 recent messages from an allowed channel, thread or forum post through the running bot |
| `neonflux_update_general` | Read and configure | Updates the command prefix and reply style with revision checking                                    |
| `neonflux_apply_config`   | Read and configure | Queues a validated change for an allowed family and optionally waits for the bot to apply it         |

## Channel message filtering

Enabling **Allow reading Fluxer channel messages** keeps the token read-only so untrusted chat messages cannot modify bot settings

- Switch between **Whitelist** (only selected channels or categories) and **Blacklist** (all readable channels except selected ones) using the searchable channel picker
- Leaving the picker empty allows reading every channel where both NeonFlux and the token creator hold View channel and Read message history
- Selecting a category applies to every channel and forum post inside that category

## Security guardrails

- Every configuration change queued over MCP still runs through the bot's live Fluxer permission check on the manager who created the token, optimistic revision checks and the server audit log
- High-risk security families stay blocked over MCP even with a read-write token: Anti-nuke, bot-only staff rights, server lockdown, jail, moderation rules, security alerts and private moderation cases require the web dashboard or chat commands
- The `/api/mcp` endpoint enforces bearer token format checks, a 128 KiB request limit and per-IP plus per-token rate limits
