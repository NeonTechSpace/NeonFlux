// Offline NeonFlux definition for `fluxerly simulate` and `fluxerly dev`, using the simulator's seeded TestWorld server ID
// and lightweight in-memory stores for general settings, AFK and setup checks, with no credentials, backend deployment or
// network calls. Importing this file starts nothing. Run `pnpm --filter @neonflux/bot run simulate` for a terminal session
// or `pnpm --filter @neonflux/bot run dev:playground` for the local browser playground
import type { AfkStatus } from "@neonflux/contracts/afk"
import type { GeneralNickname } from "@neonflux/contracts/general"
import { DashboardOverviewSection } from "@neonflux/contracts/setup"
import { permissionBits, type BotOptions } from "@neontechspace/fluxerly/effect"
import { createFixtures } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import type { AfkStore } from "../src/afk-store.ts"
import { createBotOptions } from "../src/bot.ts"
import { forgetPrefix, type GeneralSettingsStore, type ReplyStyle } from "../src/general-settings.ts"
import { neonfluxCapabilities, type SetupStore } from "../src/setup-check.ts"

const fixtures = createFixtures()
const serverId = fixtures.ids.guild
const token = Redacted.make("synthetic-neonflux-simulate-token")
const simulatedSince = Date.parse(fixtures.message().timestamp)

let prefix = "!"
// Plain text keeps card replies such as !help, !setup and !health readable in the terminal and assertable by :export
let replyStyle: ReplyStyle = "text"
let revision = 1
let nickname: GeneralNickname = { nickname: null, revision: 0, result: null }
const afkStatuses = new Map<string, AfkStatus>()

const general: GeneralSettingsStore = {
    get: () => Effect.sync(() => ({ prefix, replyStyle, revision })),
    set: (_actorId, change, expectedRevision) =>
        Effect.sync(() => {
            if (expectedRevision !== revision) return { saved: false as const, conflict: true as const, revision }
            if ("prefix" in change) prefix = change.prefix
            else replyStyle = change.replyStyle
            revision++
            return { saved: true as const, revision }
        }),
    nickname: () => Effect.sync(() => nickname),
    setNickname: (_actorId, value, createdAt, expectedRevision) =>
        Effect.sync(() => {
            const nextRevision = (expectedRevision ?? nickname.revision) + 1
            nickname = {
                nickname: value,
                revision: nextRevision,
                result: { state: "pending", nickname: value, at: createdAt },
            }
            return { revision: nextRevision }
        }),
    recordNickname: (nicknameRevision, value, result) =>
        Effect.sync(() => {
            if (nicknameRevision !== nickname.revision) return { recorded: false }
            nickname = {
                ...nickname,
                result:
                    result.state === "applied"
                        ? { state: "applied", nickname: value, at: nickname.result?.at ?? simulatedSince }
                        : {
                              state: "failed",
                              nickname: value,
                              at: nickname.result?.at ?? simulatedSince,
                              error: result.error,
                          },
            }
            return { recorded: true }
        }),
}

const afk: AfkStore = {
    set: (userId, reason) =>
        Effect.sync(() => {
            const status: AfkStatus = { userId, reason, since: simulatedSince }
            afkStatuses.set(userId, status)
            return status
        }),
    observe: (userId, mentionedUserIds) =>
        Effect.sync(() => ({
            cleared: afkStatuses.delete(userId),
            statuses: mentionedUserIds.flatMap((id) => {
                const status = afkStatuses.get(id)
                return status ? [status] : []
            }),
        })),
}

const setup: SetupStore = {
    status: () =>
        Effect.succeed({
            sections: DashboardOverviewSection.literals.map((id) => ({ id, state: "off" as const })),
            managedRoles: [],
            staffRoleIds: { moderation: [], cases: [], automod: [], security: [], appeals: [] },
            threadFeatures: [],
        }),
    ready: () => Effect.succeed({ queued: false }),
    record: () => Effect.succeed({ recorded: true }),
    recovery: (id) => Effect.succeed({ serverId: id, truncated: false, entries: [] }),
}

// Resets in-memory state on each boot so :reset and repeated tests importing this file start clean
function resetState() {
    prefix = "!"
    replyStyle = "text"
    revision = 1
    nickname = { nickname: null, revision: 0, result: null }
    afkStatuses.clear()
    forgetPrefix(serverId)
}

const options = createBotOptions({ token, serverId }, { afk, general, setup })

// Exercise the same baseline as !health without granting the simulator optional staff powers
const botPermissions = permissionBits.from(neonfluxCapabilities.basePermissions)
export const simulateWorld = {
    botPermissions,
    enforcePermissions: true,
    enforceCapabilities: { permissions: botPermissions },
}

export const bot: BotOptions<unknown> = {
    ...options,
    setup: (client) => Effect.sync(resetState).pipe(Effect.andThen(options.setup(client))),
}
