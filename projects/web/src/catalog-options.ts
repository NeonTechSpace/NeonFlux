import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"

const POST_CHANNEL_TYPES: ReadonlySet<number> = new Set([
    ChannelType.Text,
    ChannelType.Announcement,
    ChannelType.Forum,
    ChannelType.Media,
])

export const publicationChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter(
        (channel) => channel.type === ChannelType.Text || channel.type === ChannelType.Announcement,
    ) ?? []
/** Text and announcement channels, plus forum and media channels, where each card becomes its own post */
export const postChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => POST_CHANNEL_TYPES.has(channel.type)) ?? []
/** Channels a message rule or filter can name. A message in a thread or forum post counts as in its parent channel */
export const messageChannels = postChannels
export const selectableRoles = (catalog?: DashboardCatalog) =>
    catalog?.roles.filter((role) => role.id !== catalog.serverId) ?? []
