import { dashboardPage } from "./signalled-worker.ts"
import { SERVER_ROLES, STRUCTURE_CHANNELS } from "@neonflux/contracts/common"
import type { DashboardCatalogSnapshot } from "@neonflux/contracts/dashboard"
import {
    ChannelType,
    Permissions,
    errors,
    hierarchy,
    isThreadChannel,
    type Client,
    type GuildChannel,
} from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { DashboardCatalogAnswer, DashboardCatalogStore } from "./dashboard-catalog-store.ts"
import { clip } from "./reply-style.ts"
import { sorted } from "./structure.ts"
import { offeredVoiceRegions } from "./voice-management.ts"

const MANAGE_SERVER = Permissions.Administrator | Permissions.ManageGuild
const has = (bits: bigint, permission: bigint) => (bits & permission) === permission
const label = (name: string | undefined, id: string) => clip(name?.trim() ? name : id, 100, "")

type NumericGuildChannel = GuildChannel & { readonly type: number }

const isCatalogChannel = (channel: GuildChannel, serverId: string): channel is NumericGuildChannel =>
    channel.guildId === serverId &&
    !isThreadChannel(channel) &&
    typeof channel.type === "number" &&
    Number.isSafeInteger(channel.type) &&
    channel.type >= 0 &&
    channel.type <= 1000

/** Handles queued on-demand channel and role catalog reads for one server, reading Fluxer once per server pass */
export function processDashboardCatalogPass(store: DashboardCatalogStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready(serverId)
        if (jobs.length === 0) return

        const serverRead = yield* Effect.gen(function* () {
            const guild = yield* client.guilds.fetch(serverId, { timeoutMs: 5000 })
            const roles = yield* client.roles.fetchAll(serverId, { timeoutMs: 5000 })
            const allChannels = yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })
            if (guild.id !== serverId || roles.some((role) => role.guildId !== serverId)) {
                return yield* Effect.fail("identity-mismatch")
            }
            const channels = allChannels.filter((channel) => isCatalogChannel(channel, serverId))
            const higherRoleIds = yield* client.members.getOrFetchSelf(serverId).pipe(
                Effect.flatMap((bot) =>
                    Effect.try(() =>
                        roles
                            .filter((role) => role.id !== serverId)
                            .filter((role) => !hierarchy.canManageRole({ guild, actor: bot, role, roles }))
                            .map((role) => role.id),
                    ),
                ),
                Effect.catch(() => Effect.succeed(undefined)),
            )
            return { guild, roles, channels, higherRoleIds }
        }).pipe(
            Effect.map((data) => ({ ok: true as const, data })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
        )

        if (!serverRead.ok) {
            for (const job of jobs) {
                yield* store
                    .answer(serverId, job.userId, job.requestedAt, { ok: false, failure: "error" })
                    .pipe(Effect.ignore)
            }
            return dashboardPage(jobs, 10)
        }

        const { guild, roles, channels, higherRoleIds } = serverRead.data
        const mappedRoles = roles.slice(0, SERVER_ROLES).map((role) => ({
            id: role.id,
            name: label(role.name, role.id),
            position: Math.max(0, Math.min(10000, Math.trunc(role.position))),
            ...(role.managed ? { managed: true } : {}),
            hoist: role.hoist,
            hoistPosition:
                typeof role.hoistPosition === "number" && Number.isSafeInteger(role.hoistPosition)
                    ? role.hoistPosition
                    : null,
            permissions: String(role.permissions),
        }))
        const serverName = guild.name?.trim() ? clip(guild.name.trim(), 100, "") : undefined
        const voiceRegions = yield* offeredVoiceRegions(client)

        for (const job of jobs) {
            const outcome: DashboardCatalogAnswer = yield* client.members
                .fetch({ guildId: serverId, userId: job.userId }, { timeoutMs: 5000 })
                .pipe(
                    Effect.map((actor): DashboardCatalogAnswer => {
                        if (actor.guildId !== serverId || actor.userId !== job.userId) {
                            return { ok: false, failure: "error" }
                        }
                        const serverBits = client.permissions.calculate({ guild, member: actor, roles })
                        if (guild.ownerId !== job.userId && (serverBits & MANAGE_SERVER) === 0n) {
                            return { ok: false, failure: "access" }
                        }
                        const actorBits = new Map(
                            channels.map((channel) => [
                                channel.id,
                                client.permissions.calculate({ guild, member: actor, roles, channel }),
                            ]),
                        )
                        const sees = (channel: GuildChannel) => has(actorBits.get(channel.id)!, Permissions.ViewChannel)
                        const visible = channels.filter(
                            (channel) =>
                                sees(channel) ||
                                (channel.type === ChannelType.Category &&
                                    channels.some((child) => child.parentId === channel.id && sees(child))),
                        )
                        const mappedChannels = sorted(visible)
                            .slice(0, STRUCTURE_CHANNELS)
                            .map(({ channel, parentId }) => ({
                                id: channel.id,
                                name: label(channel.name, channel.id),
                                type: (channel as NumericGuildChannel).type,
                                ...(parentId ? { parentId } : {}),
                            }))
                        const snapshot: DashboardCatalogSnapshot = {
                            serverId,
                            ...(serverName !== undefined ? { serverName } : {}),
                            ...(guild.ownerId ? { ownerId: guild.ownerId } : {}),
                            channels: mappedChannels,
                            roles: mappedRoles,
                            ...(higherRoleIds ? { higherRoleIds } : {}),
                            ...(voiceRegions.length ? { voiceRegions } : {}),
                        }
                        return { ok: true, snapshot }
                    }),
                    Effect.catch((error) =>
                        Effect.succeed<DashboardCatalogAnswer>({
                            ok: false,
                            failure: errors.isNotFound(error) ? "access" : "error",
                        }),
                    ),
                )
            yield* store.answer(serverId, job.userId, job.requestedAt, outcome).pipe(Effect.ignore)
        }
        return dashboardPage(jobs, 10)
    })
}
