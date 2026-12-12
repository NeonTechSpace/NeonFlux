---
title: MCP access
description: Connect MCP-compatible AI clients to a server's NeonFlux dashboard through scoped, revocable per-server tokens
---

MCP access lets MCP v2 (`2026-07-28`) AI clients inspect and manage a server's NeonFlux dashboard over stateless Streamable HTTP at `/api/mcp` on the dashboard host, using `server/discover`, `tools/list` and `tools/call` without sharing browser sign-in cookies or bot secrets

## Create a token

Under **Insights → MCP access**, active tokens appear first. Expired and revoked tokens are grouped below them

1. Under **Create token**, enter a label for the client
2. Choose an access mode
    - **Read only** (default) lets the client inspect settings, roles, channels and reports
    - **Read settings and chat** also lets the client read messages in permitted channels and threads. It cannot change settings or send messages
    - **Read and edit** lets the client change settings, send messages and reorganize channels. It cannot read chat history
3. For chat access, [choose channels](#channel-message-filtering) or explicitly allow all readable channels
4. Select an expiry of 7, 30, 60 or 90 days and create the token
5. Copy the token or the client JSON right away. Both contain the secret, which appears only once. NeonFlux stores a hash and a short display prefix

## Manage tokens

Under **Tokens for this server**, select **Rename** next to an active token, edit the label and select **Save**. Connected clients keep working with the same token, permissions and expiry. The audit log keeps the old and new labels

Each server can keep up to 10 active tokens. Select **Revoke**, check the label and select **Confirm revoke** to disconnect that client. Revocation blocks new requests and pending changes that still need authorization. Work the bot has already started applying may finish

## Available tools

The client lists only the tools available to its token. Read-only tokens can preview a structure change with `previewOnly: true`. Only **Read and edit** tokens can save it

Live channel, role and message reads wait up to 30 seconds for the bot. General and Analytics changes also wait for the bot to confirm that the token creator still has Manage community, Administrator or server ownership

| Tool                        | Access                          | What it does                                                                                                                                                                    |
| --------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neonflux_get_overview`     | All tokens                      | Returns feature setup states, general settings, token scope and available configuration families                                                                                |
| `neonflux_get_health`       | All tokens                      | Returns the latest permission and safety check, with an optional live refresh                                                                                                   |
| `neonflux_list_families`    | All tokens                      | Lists all 37 configuration families and special dashboard sections accessible over MCP                                                                                          |
| `neonflux_describe_family`  | All tokens                      | Returns operation examples, revision notes and limits for any config family or special section                                                                                  |
| `neonflux_list_channels`    | All tokens                      | Lists the visible server channel catalog (including voice, stage and link channels) for config tokens, or filtered message-readable channels and active threads for chat tokens |
| `neonflux_list_roles`       | All tokens                      | Lists server roles with IDs, positions, colors and flags for configuring role-based settings                                                                                    |
| `neonflux_read_config`      | All tokens                      | Reads live settings, current revision and recent jobs for any of the 37 config families or `general`, `roles`, `messages`, `logs`, `analytics` and `recovery`                   |
| `neonflux_read_structure`   | All tokens                      | Reads server categories, channels, active threads and last save results, with an optional live refresh                                                                          |
| `neonflux_get_audit_log`    | All tokens                      | Reads up to 25 recent audit log entries, or fetches the before-and-after change table for one `entryId`, excluding private moderation case views                                |
| `neonflux_list_backups`     | All tokens                      | Lists recent backup restore plan metadata                                                                                                                                       |
| `neonflux_get_job_status`   | All tokens                      | Checks the status of a queued `config`, `roles`, `message` or `logs` job by `jobId`                                                                                             |
| `neonflux_read_messages`    | Read settings and chat          | Reads up to 50 recent messages from an allowed channel, thread or forum post through the running bot                                                                            |
| `neonflux_update_general`   | Read and edit                   | Updates the command prefix and reply style with revision checking                                                                                                               |
| `neonflux_apply_config`     | Read and edit                   | Queues a validated change for any of the 37 configuration families and optionally waits for the bot to apply it                                                                 |
| `neonflux_apply_roles`      | Read and edit                   | Queues reaction role panel, autorole or verification changes (with optional panel message posting or editing) and waits for completion                                          |
| `neonflux_send_message`     | Read and edit                   | Sends a one-off text or rich embed message to a Fluxer channel through NeonFlux and optionally waits for delivery status                                                        |
| `neonflux_apply_logs`       | Read and edit                   | Queues channel logging module, route, event override, channel filter or webhook post changes and waits for the bot to apply them                                                |
| `neonflux_update_analytics` | Read and edit                   | Turns aggregated server analytics collection on or off with revision checking                                                                                                   |
| `neonflux_save_structure`   | Read (preview) or Read and edit | Previews (`previewOnly: true`) or saves category and channel renames and reorders with three-way merge checks                                                                   |

## Channel message filtering

Both NeonFlux and the token creator need View channel and Read message history. Private threads also require Manage threads for both

- **Only selected** limits message access to the selected channels and categories
- **Except selected** allows every readable channel outside the selection
- Selecting a category applies the same rule to the channels and threads inside it
- With either filter empty, creating a token requires checking **Allow all readable channels, including future channels**

## Security guardrails

- The bot checks current Fluxer permissions before applying changes. A queued structure save is tied to the exact token that requested it. The bot cannot claim the save after that token expires or is revoked
- Chat messages can contain misleading instructions. A token with chat access cannot make changes
- Private moderation cases, appeals, member history, anti-nuke incidents, member personal data, server exports and backup restore confirmation stay dashboard-only or chat-only regardless of token scope
- The `/api/mcp` endpoint enforces bearer token format checks, a 128 KiB request limit and per-IP plus per-token rate limits
