import { links, permissionBits } from "@neontechspace/fluxerly/core"

// Permissions NeonFlux's features use, requested when a server admin adds the bot.
// Fluxer lets the bot deny only permissions it holds, so channel locks need the thread ones to cover threads
const NEONFLUX_BOT_PERMISSIONS = permissionBits.from([
    "KickMembers",
    "BanMembers",
    "ManageChannels",
    "ManageGuild",
    "AddReactions",
    "ViewAuditLog",
    "ViewChannel",
    "SendMessages",
    "ManageMessages",
    "EmbedLinks",
    "ReadMessageHistory",
    "Connect",
    "MuteMembers",
    "MoveMembers",
    "ChangeNickname",
    "ManageRoles",
    "ManageWebhooks",
    "ManageThreads",
    "CreatePublicThreads",
    "CreatePrivateThreads",
    "SendMessagesInThreads",
    "ModerateMembers",
    "UpdateRtcRegion",
])

export function inviteUrl(clientId: string): string {
    return links.installation(clientId, { permissions: NEONFLUX_BOT_PERMISSIONS })
}
