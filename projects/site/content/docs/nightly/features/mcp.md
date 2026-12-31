---
title: AI access
searchTitle: Let an AI set up a Fluxer server
description: MCP access that connects AI assistants to a server's NeonFlux settings through scoped, revocable per-server keys (tokens)
---

An AI assistant can look at a server's NeonFlux settings and change them, with a key that says what it may do. No assistant has access until someone who manages the server creates a key

The assistant connects over MCP, the protocol many assistants use to reach other tools. Any assistant that connects over Streamable HTTP works, with version `2026-07-28` or one from `2025-03-26` on

## Set it up

1. On the dashboard, open **Run**, **AI access**. The form for the first key is already open
2. Give the key a **Name**, keep **See settings** and select **Create key**
3. Select **Copy the JSON** right away, since the key is never shown again, and paste it into the assistant's MCP settings

An assistant that asks for an address and a key separately takes **Copy the address** and **Copy key**

## Example

```text
Sam (to the assistant): Which features are on, and is anything missing?
Assistant: (reads the overview and the permission check) Welcome and automod are on. Tickets need a category

Sam (to the assistant): Set the warning limit to 5 warnings in 14 days
Assistant: (with a key that may change settings) Done. It is in Run, History, Changes, made through AI access
```

## What a key may do

| Choice                                | What the assistant can do                                                                                                                       |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **See settings**                      | Read settings, roles, channels, problems, changes and the permission check, and preview a channel order. It cannot change anything or read chat |
| **See settings and read chat**        | The same, and read messages in the channels it is allowed. It cannot change anything or send messages                                           |
| **Change settings and send messages** | Read and change settings, send messages, and rename and reorder channels. It cannot read chat                                                   |

Chat and changes never come together in one key, so a message in chat cannot trick an assistant into changing the server

No key ever gets private cases, appeals, member history, anti-nuke incidents, personal data, a download of the server's data or the confirmation of a restore

## Which channels it may read

A key that reads chat asks for channels:

- **Only these** lets it read the chosen channels and categories
- **All but these** lets it read every other one
- With nothing chosen, the key is created only once **Let it read every channel, also new ones** is ticked

A category covers the channels and threads inside it. NeonFlux and the member who created the key both need View channel and Read message history there, and Manage threads for private threads

## Rename, roll or remove a key

**Rename** changes only the name. Connected assistants keep working

**Roll** gives you a new key with the same name and rights, and asks how long it works. The old one stops at once, with its changes that still wait, so whatever used it needs the new key. The new key acts with the rights of whoever rolled it. Use it when a key got lost or somebody saw it

**Remove** and then **Remove the key** stops the key at once, with its changes that still wait. Work the bot already started may finish. Ended and removed keys stay under **Keys that no longer work** for 30 days

A key works for 7, 30, 60 or 90 days, chosen under **Works for**. With **No expiry** it works until someone removes it, so choose that only where the key is kept safe. A key is refused while the member who created it no longer manages the server, and the list says so

## Connect by hand

The address is under **MCP address**. It ends in `/api/mcp` on the dashboard's own domain. The JSON looks like this:

```json
{
    "mcpServers": {
        "neonflux": {
            "type": "http",
            "url": "https://dashboard.example/api/mcp",
            "headers": { "Authorization": "Bearer nf_mcp_..." }
        }
    }
}
```

There is no handshake and no session. A client calls `server/discover`, `tools/list` and `tools/call`, and sends the headers `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`

## Tools

`tools/list` returns only what the key may use

### Every key

| Tool                       | What it does                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `neonflux_get_overview`    | Shows which features are on or need a step, general settings, and what the key may do                                                          |
| `neonflux_get_health`      | Shows the latest permission and safety check, or runs a new one                                                                                |
| `neonflux_list_families`   | Lists the 38 groups of settings and the special sections                                                                                       |
| `neonflux_describe_family` | Explains one group: Example changes, revisions and limits                                                                                      |
| `neonflux_read_config`     | Reads the current settings, revision and recent changes of one group, or of `general`, `roles`, `messages`, `logs`, `analytics` and `recovery` |
| `neonflux_list_channels`   | Lists the channels. With a key that reads chat, only those it may read, with active threads                                                    |
| `neonflux_list_roles`      | Lists the roles with IDs, positions, colors and flags                                                                                          |
| `neonflux_read_structure`  | Reads categories, channels, active threads and the last save                                                                                   |
| `neonflux_get_audit_log`   | Reads up to 25 recent changes, or one with its values before and after. Views of private cases are left out                                    |
| `neonflux_list_backups`    | Lists recent restore plans, without their content                                                                                              |
| `neonflux_get_job_status`  | Says whether a change was applied yet                                                                                                          |
| `neonflux_save_structure`  | Previews a new channel order with `previewOnly: true`, and saves it with a key that may change settings                                        |

### See settings and read chat

| Tool                     | What it does                                                                 |
| ------------------------ | ---------------------------------------------------------------------------- |
| `neonflux_read_messages` | Reads up to 50 recent messages from an allowed channel, thread or forum post |

### Change settings and send messages

| Tool                        | What it does                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `neonflux_apply_config`     | Changes any of the 38 groups of settings                                                   |
| `neonflux_update_general`   | Changes the command prefix and the reply style                                             |
| `neonflux_apply_roles`      | Changes reaction role panels, autorole and verification, and posts or edits their messages |
| `neonflux_apply_logs`       | Changes logs                                                                               |
| `neonflux_update_analytics` | Turns statistics on or off                                                                 |
| `neonflux_send_message`     | Sends one message, as text or with an embed                                                |

## How it works

- A change runs with the current rights of the member who created the key, and is checked like one on the dashboard. It appears in **Run**, **History**, **Changes** as made through AI access
- A change someone else made meanwhile is never overwritten. The assistant gets the conflict back and reads the settings again
- Reading live channels, roles and messages waits up to 30 seconds for the bot
- Messages from chat can hold misleading instructions, and an assistant that reads them should treat them as untrusted text
- NeonFlux stores only a hash of a key and its first characters. The key gives no access to anyone's account

## Limits

- Up to 10 working keys per server, for up to 90 days or without an expiry
- Up to 100 channels and categories in a key's list
- 300 requests a minute per address, or per home network with IPv6, and 120 per key, with up to 128 KiB each
