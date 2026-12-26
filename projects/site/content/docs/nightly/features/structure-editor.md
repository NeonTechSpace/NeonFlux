---
title: Channel order
description: Rename and reorder a Fluxer server's categories and channels in one structure editor on the dashboard, review all pending changes and save at once
---

Staff rename and reorder categories and channels on the dashboard, look the result over and save everything at once. Nothing changes on the server before that. It has no chat command

## Set it up

1. On the dashboard, open **Run**, **Channels**
2. Drag a channel to move it, or choose it and change its **Name**
3. Select **Review changes**. Each change says whether it can be saved
4. Select **Save changes**. **Last save** lists what happened to each one

NeonFlux and the member who saves both need Manage channels in each changed channel

## Example

```text
Dashboard:  Rename "Chat" to "Community chat"
Dashboard:  Drag "voice-1" into the "Voice" category
Dashboard:  Review changes, then Save changes
```

**Last save** then lists both changes as **Saved**

## Move and rename

- Drag a row before, after or into another one. **Move up** and **Move down**, or Alt+Up and Alt+Down, move it too
- **Category** beside the list puts a channel into another category, or into none
- **Undo** takes back the last change, × in the list of unsaved changes takes back one row, and **Discard all** asks once more and drops everything
- **Changes only** hides rows that stay as they are, and **Search channels** finds one
- **Show closed threads** loads a channel's 100 most recently closed threads, to look at. Threads cannot be moved

A moved channel keeps its own permissions and does not take those of its new category

Unsaved changes stay in the browser tab when the member leaves the page or the server

## What a change can come back with

| In the review         | What it means                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| **Will be saved**     | Nothing stands in the way                                                                              |
| **Already like this** | The server already has it that way                                                                     |
| **Changed elsewhere** | Someone changed the channel since the page read the server. It is left alone, and the others are saved |
| **Not possible**      | The channel or its new category is gone, or something else keeps it out. The reason stands beside it   |
| **Not allowed**       | The member lacks Manage channels there                                                                 |

After a save, **Outcome unknown** means that Fluxer did not confirm the change. NeonFlux never repeats it, so the server has to be checked before saving again

## How it works

- The page shows the channels the signed-in member can view, as they were when it opened. **Load again** reads the server anew, at most every 10 seconds, and the page says when channels changed in the meantime
- Saving reads the server once more and checks every change against the member's current permissions. The bot then makes the changes itself
- Each saved change appears in the [audit log](./logs.md#audit-log), in **Run**, **History**, **Changes**

## Limits

- A save holds at most 100 changes and writes for at most 90 seconds
- Permissions, new channels and deleting channels are not part of this page and stay in Fluxer
- Fluxer may refuse part of a new order. Each move is then reported by where its channel ended up
