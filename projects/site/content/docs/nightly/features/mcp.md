---
title: MCP access
description: Connect MCP-compatible AI clients to a server's NeonFlux dashboard through scoped, revocable per-server tokens
---

MCP access lets MCP v2 (`2026-07-28`) AI clients inspect and manage a server's NeonFlux dashboard over stateless Streamable HTTP at `/api/mcp` on the dashboard host, using `server/discover`, `tools/list` and `tools/call` without sharing browser sign-in cookies or bot secrets

## Create a token

Open **Insights → MCP access** in the dashboard for a managed server

1. Enter a clear label such as `Claude Desktop` or `T3 Code`
2. Choose a token access mode:
    - **Read and edit** for full dashboard parity across all 37 configuration families, reaction roles, autorole, verification, sending messages and embeds, channel logs, analytics and server structure while keeping chat reading off for prompt-injection safety
    - **Read only** (default) to inspect all server settings, channels, roles, structure, analytics, recovery inbox, health checks and audit log details without changing anything
    - **Read + chat messages** for read-only inspection plus reading Fluxer channel messages and active forum or thread posts, with an optional channel whitelist or blacklist
3. Pick an expiry from 7 to 90 days and select the create button (**Create read-and-edit token**, **Create read-only token** or **Create message-reading token**)
4. Copy the token, endpoint URL and client JSON right away. NeonFlux stores only a SHA-256 hash and never displays the token again

Each server can keep up to 10 active tokens. Revoking a token in the dashboard blocks new requests and cancels any queued MCP changes immediately

## Available tools

| Tool                        | Access                          | What it does                                                                                                                                                                    |
| --------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neonflux_get_overview`     | All tokens                      | Returns feature setup states, general settings, token scope and available configuration families                                                                                |
| `neonflux_get_health`       | All tokens                      | Returns the latest permission and safety check, with an optional live refresh                                                                                                   |
| `neonflux_list_families`    | All tokens                      | Lists all 37 configuration families and special dashboard sections accessible over MCP                                                                                          |
| `neonflux_describe_family`  | All tokens                      | Returns exact valid operation schemas, examples, revision notes and limits for any config family or special section                                                             |
| `neonflux_list_channels`    | All tokens                      | Lists the visible server channel catalog (including voice, stage and link channels) for config tokens, or filtered message-readable channels and active threads for chat tokens |
| `neonflux_list_roles`       | All tokens                      | Lists server roles with IDs, positions, colors and flags for configuring role-based settings                                                                                    |
| `neonflux_read_config`      | All tokens                      | Reads live settings, current revision and recent jobs for any of the 37 config families or `general`, `roles`, `messages`, `logs`, `analytics` and `recovery`                   |
| `neonflux_read_structure`   | All tokens                      | Reads server categories, channels, active threads and last save results, with an optional live refresh                                                                          |
| `neonflux_get_audit_log`    | All tokens                      | Reads up to 25 recent audit log entries, or fetches the before-and-after change table for one `entryId`, excluding private moderation case views                                |
| `neonflux_list_backups`     | All tokens                      | Lists recent backup restore plan metadata                                                                                                                                       |
| `neonflux_get_job_status`   | All tokens                      | Checks the status of a queued `config`, `roles`, `message` or `logs` job by `jobId`                                                                                             |
| `neonflux_read_messages`    | Read + chat messages            | Reads up to 50 recent messages from an allowed channel, thread or forum post through the running bot                                                                            |
| `neonflux_update_general`   | Read and edit                   | Updates the command prefix and reply style with revision checking                                                                                                               |
| `neonflux_apply_config`     | Read and edit                   | Queues a validated change for any of the 37 configuration families and optionally waits for the bot to apply it                                                                 |
| `neonflux_apply_roles`      | Read and edit                   | Queues reaction role panel, autorole or verification changes (with optional panel message posting or editing) and waits for completion                                          |
| `neonflux_send_message`     | Read and edit                   | Sends a one-off text or rich embed message to a Fluxer channel through NeonFlux and optionally waits for delivery status                                                        |
| `neonflux_apply_logs`       | Read and edit                   | Queues channel logging module, route, event override, channel filter or webhook post changes and waits for the bot to apply them                                                |
| `neonflux_update_analytics` | Read and edit                   | Turns aggregated server analytics collection on or off with revision checking                                                                                                   |
| `neonflux_save_structure`   | Read (preview) or Read and edit | Previews (`previewOnly: true`) or saves category and channel renames and reorders with three-way merge checks                                                                   |

## Channel message filtering

Selecting **Read + chat messages** keeps the token read-only so untrusted chat messages cannot modify bot settings. Servers that need both chat reading and config editing can create one **Read + chat messages** token and one **Read and edit** token

- Switch between **Whitelist** (only selected channels or categories) and **Blacklist** (all readable channels except selected ones) using the searchable channel picker
- Leaving the picker empty allows reading every channel where both NeonFlux and the token creator hold View channel and Read message history
- Selecting a category applies to every channel and forum post inside that category

## Security guardrails

- Every write queued over MCP runs through the bot's live Fluxer permission check on the token creator (including Owner or Administrator requirements where applicable), optimistic revision checks, DEFCON restrictions and the server audit log
- **Read + chat messages** tokens always stay read-only to prevent prompt injection from untrusted chat messages
- Private moderation cases, appeals, member history, anti-nuke incidents, member personal data, server exports and backup restore confirmation stay dashboard-only or chat-only regardless of token scope
- The `/api/mcp` endpoint enforces bearer token format checks, a 128 KiB request limit and per-IP plus per-token rate limits
