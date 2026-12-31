import { SERVER_ROLES } from "@neonflux/contracts/common"
import type { StaffClass } from "@neonflux/contracts/moderation"
import {
    BotReport,
    RecoveryInbox,
    SETUP_PROBLEM_LIMIT,
    SetupReadyResult,
    SetupRecordResult,
    SetupStatus,
    type DashboardOverviewSection,
    type RecoverySource,
    type SetupProblem,
} from "@neonflux/contracts/setup"
import { fetchChannelsBatchEffect } from "@neontechspace/fluxerly/bulk"
import {
    format,
    hierarchy,
    isThreadChannel,
    permissionBits,
    Permissions,
    type BotEventContext,
    type Client,
    type Guild,
    type GuildRole,
} from "@neontechspace/fluxerly/effect"
import { defineCapabilities, evaluatePreflight, type FeatureCapability } from "@neontechspace/fluxerly/preflight"
import { Clock, Effect, Schema } from "effect"
import { dashboardUrl } from "./install-note.ts"
import type { BotConfig } from "./config.ts"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"
import { managerReadFailed, readServerManagerAuthority, withPrefix } from "./general-settings.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { fixSentence, labelList, permissionNames, sentenceList } from "./permission-fix.ts"
import { ago, clip, code, notSetUp, replyCard, replyText } from "./reply-style.ts"
import { rightsAboveDefault, type BotRight, type RightsSettings } from "@neonflux/contracts/rights"
import { readAuthenticatedBotId, readSafetyAuthority } from "./safety-permissions.ts"
import { alertActionPermissions } from "./alerts-worker.ts"
import { privateChannel } from "./lockdown-permissions.ts"
import { membersView } from "./reports.ts"
import { fluxerly, ServerTrouble } from "./trouble.ts"

export function createSetupStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    return {
        recovery: (serverId: string, removalsBefore?: number) =>
            request("/recovery/list", { serverId, ...(removalsBefore !== undefined ? { removalsBefore } : {}) }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(RecoveryInbox)),
            ),
        status: (serverId: string) =>
            request("/setup/status", { serverId }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SetupStatus))),
        ready: (serverId: string) =>
            request("/setup/ready", { serverId }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SetupReadyResult))),
        /**
         * unasked is a check the website did not wait for, which becomes the latest one all the same. report is what the bot adds for the
         * dashboard's problem report
         */
        record: (
            serverId: string,
            problems: readonly SetupProblem[],
            { unasked, report }: { readonly unasked?: true; readonly report?: BotReport | undefined },
        ) => {
            const answer = { serverId, problems, ...(unasked ? { unasked } : {}) }
            return request("/setup/record", report ? { ...answer, report } : answer).pipe(
                // The check matters more than what the bot adds to it, which an older backend does not know and which can
                // make a long answer too large
                Effect.catch((error) =>
                    report && (error.status === 400 || error.status === 413)
                        ? request("/setup/record", answer)
                        : Effect.fail(error),
                ),
                Effect.flatMap(Schema.decodeUnknownEffect(SetupRecordResult)),
            )
        },
    }
}
export type SetupStore = ReturnType<typeof createSetupStore>

/** What the bot runs on and what went wrong since it started, or nothing when a part has no shape the backend knows */
const botReport = (client: Pick<Client, "diagnostics">) =>
    Effect.gen(function* () {
        const { counters } = client.diagnostics(),
            sdk = fluxerly()
        return yield* Schema.decodeUnknownEffect(BotReport)({
            commit: process.env.NEONFLUX_COMMIT?.slice(0, 7) || "source",
            fluxerly: sdk.version,
            node: process.versions.node,
            startedAt: Math.round((yield* Clock.currentTimeMillis) - process.uptime() * 1000),
            totals: {
                reconnects: counters.reconnects,
                rateLimitWaits: counters.rateLimitWaits,
                eventsDropped: Object.values(counters.eventsDropped).reduce((sum, count) => sum + count, 0),
                handlerFailures: counters.handlerFailures,
            },
            failures: (yield* ServerTrouble)?.list() ?? [],
            fluxer: sdk.warnings,
        })
    }).pipe(Effect.catch(() => Effect.succeed(undefined)))

const send = Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks
/** What replies and every feature need, checked server-wide */
const basePermissions = send | Permissions.ReadMessageHistory
// Each feature's server-wide permissions, its name and the next step when it is off or needs setup. A feature that assigns roles also needs Manage roles
const features: Record<DashboardOverviewSection, { name: string; permissions: bigint; on: string; setup?: string }> = {
    custom: {
        name: "Custom commands",
        permissions: 0n,
        on: "Turn it on with `!custom module on`",
        setup: 'Create one with `!custom create <name> text "response"`',
    },
    auto: {
        name: "Autoresponders",
        permissions: 0n,
        on: "Turn it on with `!auto module on`",
        setup: 'Create one with `!auto create <name> exact "trigger" text "response"`',
    },
    moderation: {
        name: "Moderation",
        permissions:
            Permissions.KickMembers | Permissions.BanMembers | Permissions.ModerateMembers | Permissions.ManageMessages,
        on: "Turn it on with `!mod module on`",
    },
    cleanup: {
        name: "Message cleanup",
        permissions: Permissions.ManageMessages,
        on: "Turn it on with `!cleanup module on`",
        setup: "Add a channel with `!cleanup configure #channel <age>`, then `!cleanup enable #channel`",
    },
    logs: {
        name: "Metadata logs",
        permissions: Permissions.ViewAuditLog,
        on: "Turn it on with `!logs metadata module on`",
        setup: "Choose a staff channel for security logs with `!logs metadata route security #channel on`",
    },
    reaction: {
        name: "Reaction roles",
        permissions: Permissions.AddReactions,
        on: 'Post a panel with `!roles post #channel "Pick a color" <emoji> @role`, which turns it on',
        setup: 'Post a panel with `!roles post #channel "Pick a color" <emoji> @role`',
    },
    autorole: {
        name: "Autorole",
        permissions: Permissions.ManageRoles,
        on: "Turn it on with `!autorole module on`",
        setup: "Add a role with `!autorole add @role`",
    },
    verification: {
        name: "Rules verification",
        permissions: Permissions.ManageRoles | Permissions.AddReactions,
        on: "Turn it on with `!verify module on`",
        setup: 'Post the rules panel with `!verify set #channel @role <emoji> "Read the rules and react"`. Automatic roles wait until members accept the rules',
    },
    rolepicker: {
        name: "Role picker",
        permissions: Permissions.ManageRoles,
        on: "Turn it on with `!rolepicker on`",
        setup: "Add a menu with `!rolepicker menu add interests multi`",
    },
    temproles: {
        name: "Temporary roles",
        permissions: Permissions.ManageRoles,
        on: "Give one with `!temprole add @member @role 7d`",
    },
    onboarding: {
        name: "Newcomer checklist",
        permissions: Permissions.ManageRoles,
        on: "Add a step with `!onboarding add rules`, then `!onboarding on`",
        setup: "Add a step members can finish, such as the rules with `!onboarding add rules`, and turn on the greeting that carries the checklist. `!onboarding status` names it",
    },
    publishing: {
        name: "Publishing",
        permissions: 0n,
        on: "Start a draft with `!publish create <name>`, then post it with `!publish send <name> #channel`",
    },
    greetings: {
        name: "Welcome and goodbye",
        permissions: 0n,
        on: "Turn it on with `!welcome set #channel Hi {user.mention}, welcome to {server.name}`",
        setup: "Finish the verification, since a greeting waits for it. `!setup verification` names the step",
    },
    schedules: {
        name: "Scheduled posts",
        permissions: 0n,
        on: "Turn it on with `!publish schedule module on`",
        setup: "Choose a draft, channel and future time, for example `!publish schedule create update draft news #channel 2030-01-15T12:00 UTC reject`",
    },
    tickets: {
        name: "Tickets",
        permissions: Permissions.ManageChannels | Permissions.ManageRoles,
        on: "Turn it on with `!ticket module on`",
        setup: "Create a private category with `!ticket category create support private none none`",
    },
    leveling: { name: "Leveling", permissions: 0n, on: "Turn it on with `!level module on`" },
    milestones: {
        name: "Birthdays and anniversaries",
        permissions: 0n,
        on: "Turn it on with `!milestone module on`",
        setup: "Choose a channel and template, for example `!milestone configure birthday #channel UTC 09:00 reject template birthday`",
    },
    // Each new card gets the bot's 👍 and 👎, which members vote with
    suggestions: {
        name: "Suggestions",
        permissions: Permissions.AddReactions,
        on: "Choose a channel with `!suggest configure #channel`, then `!suggest enable`",
        setup: "Choose a channel with `!suggest configure #channel`",
    },
    events: { name: "Events", permissions: 0n, on: "Turn it on with `!event module on`" },
    voice: {
        name: "Temporary voice rooms",
        permissions:
            Permissions.ManageChannels |
            Permissions.MoveMembers |
            Permissions.ManageRoles |
            Permissions.Connect |
            Permissions.AddReactions |
            Permissions.ManageMessages,
        on: 'Add a generator with `!voice generator add "Join to create"`',
    },
    analytics: { name: "Analytics", permissions: 0n, on: "Turn it on with `!stats on`" },
    sticky: { name: "Sticky messages", permissions: 0n, on: 'Add one with `!sticky add #channel "text"`' },
    sidebar: { name: "Dashboard link", permissions: Permissions.ManageChannels, on: "Add it with `!sidebar add`" },
    // Webhook and privilege alerts read audit entries, and invite lists and the staff names impersonation compares need Manage community
    alerts: {
        name: "Security alerts",
        permissions: Permissions.ViewAuditLog | Permissions.ManageGuild,
        on: "Turn on new bot alerts with `!alerts on bots`",
        setup: "Turn on metadata logs and send the security category to a staff channel with `!logs metadata route security #channel on`",
    },
    helpdesk: {
        name: "Help desk",
        permissions: Permissions.ManageThreads | Permissions.SendMessagesInThreads,
        on: "Add a forum with `!helpdesk forum add #forum`",
    },
    // Group rooms are temporary voice rooms that only the group may see
    lfg: {
        name: "Looking for group",
        permissions: Permissions.ManageChannels | Permissions.ManageRoles | Permissions.Connect,
        on: "Turn it on with `!lfg config on`",
        setup: "Choose the group channel and a voice generator with `!lfg config channel #channel` and `!lfg config generator #generator`",
    },
    showcase: {
        name: "Showcases",
        permissions: 0n,
        on: "Choose a channel with `!showcase channel #channel`, then `!showcase on`",
        setup: "Choose a channel with `!showcase channel #channel`",
    },
    profile: { name: "Member profiles", permissions: 0n, on: "Turn it on with `!profile on`" },
    // Alerts need permissions only in their channels, which NeonFlux checks before each alert
    youtube: {
        name: "YouTube alerts",
        permissions: 0n,
        on: "Follow a channel with `!youtube add <channel-ID> #channel`",
        setup: "Fix what `!youtube status` names, then turn each channel back on with `!youtube add <channel-ID> #channel`",
    },
    lockdown: {
        name: "Server-wide lockdown",
        permissions: Permissions.ManageRoles,
        on: "Start one with `!lockdown on [reason]`, and leave a channel out with `!lockdown exempt add #channel`",
    },
    jail: {
        name: "Jail",
        permissions: Permissions.ManageRoles | Permissions.ManageChannels,
        on: "Start with `!jail setup`, then jail a member with `!mod jail @member [length] [reason]`",
        setup: "Finish it with `!jail setup`, which makes the role and channel and closes the other channels",
    },
    rights: {
        name: "Bot-only staff rights",
        permissions: 0n,
        on: "Only the server owner turns it on, with `!mod rights on`. Then `!mod rights grant @role <rights>`",
        setup: "Give a role something to do with `!mod rights grant @role <rights>`, or turn it off with `!mod rights off`",
    },
    antinuke: {
        name: "Anti-nuke",
        permissions: Permissions.ViewAuditLog | Permissions.ManageRoles | Permissions.KickMembers,
        on: "Turn it on with `!antinuke module on`, which starts on watch only. It needs View activity log to see what accounts do",
        setup: "Choose a staff channel for alerts with `!logs channel #channel`",
    },
    // Alerts need permissions only in their channels, which NeonFlux checks before each alert
    twitch: {
        name: "Twitch alerts",
        permissions: 0n,
        on: "Follow a streamer with `!twitch add <login> #channel`",
        setup: "Fix what `!twitch status` names, then turn each streamer back on with `!twitch add <login> #channel`",
    },
    // A reminder goes by DM, and NeonFlux checks a channel only when a DM cannot be sent
    reminders: {
        name: "Personal reminders",
        permissions: 0n,
        on: "Turn them on with `!remind module on`",
        setup: "Turn them on with `!remind module on`",
    },
    // Answers need permissions only in the channel of the link, which NeonFlux checks before each one
    links: {
        name: "Link previews",
        permissions: 0n,
        on: "Turn them on with `!previews on`",
        setup: "Every platform is off. Choose a host with `!previews host x default`",
    },
    // NeonFlux deletes a report command from the channel, and a card's reactions run moderation actions with their own checks
    reports: {
        name: "Member reports",
        permissions: Permissions.ManageMessages | Permissions.AddReactions,
        on: "Choose a staff channel with `!report channel #channel`",
        setup: "Reports wait, because NeonFlux cannot post them where only staff can read. Check that channel's permissions, or choose another with `!report channel #channel`",
    },
    // A giveaway's card needs permissions only in its channel, which NeonFlux checks before it posts
    giveaways: {
        name: "Giveaways",
        permissions: 0n,
        on: "Turn them on with `!giveaway module on`, then start one with `!giveaway start 1d 1 #channel <prize>`",
        setup: "Fix what `!giveaway list` names",
    },
    // A counter is renamed with Manage channels. Its own channel may grant it, and a rename Fluxer refuses says so
    counters: {
        name: "Counter channels",
        permissions: 0n,
        on: 'Add one with `!counter add members #channel "Members: {count}"`',
        setup: 'Fix what `!counter list` names, then turn each counter back on with `!counter set #channel "Name: {count}"`',
    },
    // Posts need permissions only in their channels, which NeonFlux checks before each post
    boards: {
        name: "Boards",
        permissions: 0n,
        on: "Add one with `!board add stars ⭐ #starboard`",
        setup: "Fix what `!board list` names, then turn each board back on with `!board set <name> channel #channel`",
    },
    // Posts need permissions only in their channels, which NeonFlux checks before each post
    feeds: {
        name: "Bluesky and X feeds",
        permissions: 0n,
        on: "Follow an account with `!feed add bluesky <handle> #channel`",
        setup: "Fix what `!feed status` names, then turn each account back on with `!feed add bluesky <handle> #channel`",
    },
    freegames: {
        name: "Free games",
        permissions: 0n,
        on: "Choose a store with `!feed add epic DE #free-games`, and the same with `steam` or `gog`",
        setup: "Check `!feed status` and restore posting permissions in the selected channel",
    },
}
const featureName = (feature: DashboardOverviewSection | "general") =>
    feature === "general" ? "Replies" : features[feature].name
const squash = (value: string) => value.toLowerCase().replace(/[\s-]+/g, "")
// Commands and words people look for that neither a feature's name nor its on step holds
const otherWords: Partial<Record<DashboardOverviewSection, readonly string[]>> = {
    moderation: ["automod", "security", "defcon", "appeal", "raid"],
    leveling: ["rank", "leaderboard", "xp"],
    alerts: ["invites"],
    helpdesk: ["solved", "answer", "escalate"],
    publishing: ["announcements"],
    freegames: ["epic", "steam", "gog"],
}
// Words in a feature's name that name nothing on their own
const plainWords: ReadonlySet<string> = new Set([
    "and",
    "for",
    "only",
    "wide",
    "bot",
    "server",
    "member",
    "message",
    "channel",
    "command",
])
const singular = (word: string) => word.replace(/s$/, "")
const wordsInName = (id: DashboardOverviewSection) => [
    ...new Set(
        features[id].name
            .toLowerCase()
            .split(/[\s-]+/)
            .map(singular),
    ),
]
/**
 * The words that name each feature in !setup <feature>: its ID, its name without spaces and the command its on step uses, then the other
 * words above and each word that stands in one name only. An earlier feature wins a shared word, so publish names publishing
 */
function learnFeatureWords() {
    const ids = Object.keys(features) as DashboardOverviewSection[],
        known = new Map<string, DashboardOverviewSection>(),
        uses = new Map<string, number>()
    const learn = (id: DashboardOverviewSection, words: readonly string[]) => {
        for (const word of words.map(singular)) if (!known.has(word)) known.set(word, id)
    }
    for (const id of ids) learn(id, [id, squash(features[id].name), /`!(\w+)/.exec(features[id].on)![1]!])
    for (const id of ids) learn(id, otherWords[id] ?? [])
    for (const word of ids.flatMap(wordsInName)) uses.set(word, (uses.get(word) ?? 0) + 1)
    for (const id of ids)
        learn(
            id,
            wordsInName(id).filter((word) => uses.get(word) === 1 && !plainWords.has(word)),
        )
    return known
}
const featureWords = learnFeatureWords()
/** The feature a word or name means, in any case and in singular or plural */
export const findFeature = (query: string) => featureWords.get(singular(squash(query)))

const staticFeatures: Record<string, FeatureCapability> = {}
for (const id of Object.keys(features) as DashboardOverviewSection[]) {
    staticFeatures[id] = {
        description: features[id].name,
        permissions: permissionNames(features[id].permissions & ~basePermissions),
    }
}
/** Declarative static capability manifest for NeonFlux's base permissions and features */
export const neonfluxCapabilities = defineCapabilities({
    basePermissions: permissionNames(basePermissions),
    features: staticFeatures,
})

/**
 * The bot's missing permissions for each enabled feature, roles it assigns that rank at or above it, and gateway trouble. Reads Fluxer as
 * the bot. audit adds the safety warnings, which cost more reads
 */
export function readSetupProblems(client: Client, serverId: string, status: SetupStatus | undefined, audit = true) {
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        const { guild, roles, bot } = yield* readSafetyAuthority(client, serverId, botId)
        const enabled = [...new Set(status?.sections.filter((row) => row.state !== "off").map((row) => row.id) ?? [])]
        const enabledSet = new Set(enabled)
        const managed = status?.managedRoles.filter((entry) => enabledSet.has(entry.feature)) ?? []
        const actions = (status?.alertActions ?? []).reduce((mask, action) => mask | alertActionPermissions[action], 0n)
        const dynamicFeatures: Record<string, FeatureCapability> = {}
        for (const feature of enabled) {
            const entry = managed.find((item) => item.feature === feature)
            const required =
                (features[feature].permissions & ~basePermissions) |
                (entry ? Permissions.ManageRoles : 0n) |
                (status?.threadFeatures.includes(feature) ? Permissions.CreatePublicThreads : 0n) |
                (feature === "alerts" ? actions : 0n)
            // Keep roles in the community's role-list order so reported hierarchy problems stay deterministic
            const managedRoleIds = entry
                ? roles.filter((role) => entry.roleIds.includes(role.id)).map((role) => role.id)
                : undefined
            dynamicFeatures[feature] = {
                description: features[feature].name,
                permissions: permissionNames(required),
                ...(managedRoleIds?.length ? { managedRoleIds } : {}),
            }
        }
        const manifest = defineCapabilities({
            basePermissions: neonfluxCapabilities.basePermissions,
            features: dynamicFeatures,
        })
        const preflight = evaluatePreflight({ guild, botMember: bot, roles, activeFeatures: enabled }, manifest)
        const problems: SetupProblem[] = []
        const blockedByFeature = new Map<DashboardOverviewSection, { id: string; name: string }[]>()
        for (const problem of preflight.problems) {
            if (problem.kind === "missingGuildPermissions") {
                problems.push({
                    kind: "permissions",
                    feature: problem.feature === null ? "general" : (problem.feature as DashboardOverviewSection),
                    permissions: [...problem.missingPermissions],
                })
            } else if (problem.kind === "unmanageableRole" && problem.hierarchyBlocked && problem.feature !== null) {
                const feature = problem.feature as DashboardOverviewSection
                const list = blockedByFeature.get(feature) ?? []
                list.push({ id: problem.roleId, name: clip(problem.roleName ?? "", 100, "") || problem.roleId })
                blockedByFeature.set(feature, list)
            }
        }
        for (const entry of managed) {
            const above = blockedByFeature.get(entry.feature)
            if (above?.length) problems.push({ kind: "hierarchy", feature: entry.feature, roles: above })
            // A temporary role ends by itself once its role is gone, so nothing is left to take out there
            const deleted =
                entry.feature === "temproles"
                    ? []
                    : entry.roleIds.filter((id) => !roles.some((role) => role.id === id)).slice(0, SERVER_ROLES)
            if (deleted.length)
                problems.push({
                    kind: "deleted-roles",
                    feature: entry.feature,
                    roles: deleted.map((id) => ({ id, name: id })),
                })
        }
        if (status && audit) problems.push(...(yield* readSafetyAudit(client, serverId, guild, roles, status)))
        const gateway = client.diagnostics()
        if (gateway.state !== "Connected") problems.push({ kind: "gateway", state: gateway.state })
        return problems
    })
}

// Permissions that let a member harm the server or its members, and how many members holding them through one role count as many
const dangerous =
    Permissions.Administrator |
    Permissions.ManageGuild |
    Permissions.ManageRoles |
    Permissions.ManageChannels |
    Permissions.ManageWebhooks |
    Permissions.BanMembers |
    Permissions.KickMembers |
    Permissions.ModerateMembers |
    Permissions.ManageMessages |
    Permissions.MentionEveryone
const MANY_MEMBERS = 20
// Each counted role costs one member search. Searches share Fluxer's 40 member requests per server every 10 seconds
// (GUILD_MEMBERS) with the member reads of every other feature, and the website check answers within a minute, so a
// check counts at most this many roles
const COUNTED_ROLES = 10
// The permissions each staff class's commands check on the member who runs them. Case, automod and appeal commands check none
const staffPermissions: Record<StaffClass, bigint> = {
    moderation:
        Permissions.KickMembers |
        Permissions.BanMembers |
        Permissions.ModerateMembers |
        Permissions.ManageMessages |
        Permissions.ManageChannels,
    security: Permissions.ModerateMembers | Permissions.ManageRoles | Permissions.ManageChannels,
    cases: 0n,
    automod: 0n,
    appeals: 0n,
}
// Features that give a role to a member on their own action or join, which lifts Fluxer's verification level for that member. With
// rules verification on they wait for its web check instead
const roleGrantingFeatures = [
    "autorole",
    "reaction",
    "rolepicker",
] as const satisfies readonly DashboardOverviewSection[]
const granted = (bits: bigint) =>
    (bits & Permissions.Administrator) !== 0n ? Permissions.Administrator : bits & dangerous

/**
 * The safety audit: roles that give dangerous permissions to the everyone role or to many members, staff roles without the
 * permissions their class's commands check, and role features that let members past Fluxer's verification level, which Fluxer
 * skips for any member with a role. Member counts come from Fluxer's member search, which needs a member management permission.
 * A role whose count cannot be read is left out
 */
function readSafetyAudit(
    client: Client,
    serverId: string,
    guild: Guild,
    roles: readonly GuildRole[],
    status: SetupStatus,
) {
    return Effect.gen(function* () {
        const problems: SetupProblem[] = []
        const named = (role: GuildRole) => ({
            id: role.id,
            name: clip(role.name, 100, "") || role.id,
        })
        const everyone = roles.find((role) => hierarchy.isEveryoneRole(role, serverId))
        if (everyone && granted(everyone.permissions))
            problems.push({
                kind: "dangerous-role",
                role: named(everyone),
                permissions: permissionNames(granted(everyone.permissions)),
            })
        const risky = roles
            .filter((role) => !hierarchy.isEveryoneRole(role, serverId) && granted(role.permissions))
            .sort(
                (a, b) =>
                    Number((b.permissions & Permissions.Administrator) !== 0n) -
                        Number((a.permissions & Permissions.Administrator) !== 0n) || a.position - b.position,
            )
        for (const role of risky.slice(0, COUNTED_ROLES)) {
            const page = yield* client.members
                .search(serverId, { roleIds: [role.id], isBot: false, limit: 1 }, { timeoutMs: 5000 })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (page && !page.indexing && page.totalResultCount >= MANY_MEMBERS)
                problems.push({
                    kind: "dangerous-role",
                    role: named(role),
                    permissions: permissionNames(granted(role.permissions)),
                    members: page.totalResultCount,
                })
        }
        const on = (id: DashboardOverviewSection) => status.sections.some((row) => row.id === id && row.state === "on")
        if (on("moderation"))
            for (const staffClass of Object.keys(staffPermissions) as StaffClass[]) {
                for (const role of roles.filter((role) => status.staffRoleIds[staffClass].includes(role.id))) {
                    // A right the role holds through NeonFlux stands in for the permission its commands would check
                    const baseHeld = client.permissions.calculateForRoles({
                        guild,
                        roleIds: hierarchy.isEveryoneRole(role, serverId) ? [] : [role.id],
                        roles,
                    })
                    const delegated = rightPermissions(status.rights, role.id)
                    // Explicit bot-only grants define a limited moderator. Other actions stay unavailable.
                    if (staffClass === "moderation" && delegated !== 0n) continue
                    const held = baseHeld | delegated
                    const lacking = permissionBits.has(held, "Administrator")
                        ? 0n
                        : staffPermissions[staffClass] & ~held
                    if (lacking)
                        problems.push({
                            kind: "staff-permissions",
                            staffClass,
                            role: named(role),
                            permissions: permissionNames(lacking),
                        })
                }
            }
        // Limits above the default let a hacked staff account do more through NeonFlux before anything stops it
        if (status.rights?.grants.length) {
            const raised = rightsAboveDefault(status.rights.limits)
            if (raised.length) problems.push({ kind: "rights-limits", rights: [...raised] })
        }
        // Anti-nuke can only alert about members who hold these, so the owner should know while it is on
        if (on("antinuke")) {
            const bot = yield* client.members.getOrFetchSelf(serverId, { timeoutMs: 5000 })
            const above = hierarchy.partitionManageableRoles({
                guild,
                actor: bot,
                roleIds: risky.map((role) => role.id),
                roles,
            }).unmanageable
            const exposed = []
            for (const role of above) {
                // A bot cannot outrank itself. Keep warning for shared roles and inconclusive reads.
                if (bot.roleIds.includes(role.id)) {
                    const page = yield* client.members
                        .search(serverId, { roleIds: [role.id], limit: 2 }, { timeoutMs: 5000 })
                        .pipe(Effect.catch(() => Effect.succeed(undefined)))
                    if (page && !page.indexing && page.totalResultCount === 1 && page.members[0]?.userId === bot.userId)
                        continue
                }
                exposed.push(named(role))
            }
            if (exposed.length) problems.push({ kind: "antinuke-rank", roles: exposed })
        }
        const bypassing = on("verification") ? [] : roleGrantingFeatures.filter(on)
        if ((guild.verificationLevel ?? 0) > 0 && bypassing.length)
            problems.push({ kind: "verification-bypass", features: bypassing })
        if (status.securityLogChannelIds?.length) {
            const ids = [...new Set(status.securityLogChannelIds)]
            const batch = yield* fetchChannelsBatchEffect(client, serverId, ids, { timeoutMs: 5000 })
            const readChannel = (id: string) => {
                // Only thread parents outside the original batch need a separate lookup
                if (ids.includes(id)) return Effect.succeed(batch.channels.get(id))
                return client.channels
                    .fetch(id, { timeoutMs: 5000 })
                    .pipe(Effect.catch(() => Effect.succeed(undefined)))
            }
            for (const channelId of ids) {
                const channel = yield* readChannel(channelId)
                if (!channel || channel.guildId !== serverId) continue
                const target = isThreadChannel(channel) ? ((yield* readChannel(channel.parentId)) ?? channel) : channel
                if (!privateChannel(target, serverId, roles))
                    problems.push({
                        kind: "security-log-public",
                        channel: { id: channel.id, name: clip(channel.name ?? "", 100, "") || channel.id },
                    })
            }
        }
        if (status.reportChannelId) {
            const channel = yield* client.channels
                .fetch(status.reportChannelId, { timeoutMs: 5000 })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            const staffRoleIds = Object.values(status.staffRoleIds).flat()
            if (channel?.guildId === serverId && membersView(channel, serverId, roles, staffRoleIds))
                problems.push({
                    kind: "security-log-public",
                    feature: "reports",
                    channel: { id: channel.id, name: clip(channel.name ?? "", 100, "") || channel.id },
                })
        }
        return problems
    })
}

const rightBits: Record<BotRight, bigint> = {
    kick: Permissions.KickMembers,
    ban: Permissions.BanMembers,
    timeout: Permissions.ModerateMembers,
    purge: Permissions.ManageMessages,
    slowmode: Permissions.ManageChannels,
    lock: Permissions.ManageRoles,
    quarantine: Permissions.ModerateMembers,
    jail: Permissions.ManageRoles,
}
/** The real permissions a role needs no longer because it holds their rights */
const rightPermissions = (rights: RightsSettings | undefined, roleId: string) =>
    (rights?.enabled ? (rights.grants.find((grant) => grant.roleId === roleId)?.rights ?? []) : []).reduce(
        (bits, right) => bits | rightBits[right],
        0n,
    )
const staffCommands: Record<StaffClass, string> = {
    moderation: "!mod",
    security: "!security",
    cases: "!mod",
    automod: "!automod",
    appeals: "!appeal",
}
type Safety = Extract<
    SetupProblem,
    {
        kind:
            | "dangerous-role"
            | "staff-permissions"
            | "verification-bypass"
            | "antinuke-rank"
            | "rights-limits"
            | "security-log-public"
    }
>
const isSafety = (problem: SetupProblem): problem is Safety =>
    problem.kind === "dangerous-role" ||
    problem.kind === "staff-permissions" ||
    problem.kind === "verification-bypass" ||
    problem.kind === "antinuke-rank" ||
    problem.kind === "rights-limits" ||
    problem.kind === "security-log-public"
/** A safety warning as a sentence that names its fix */
function safetyText(problem: Safety) {
    const them = (names: readonly string[]) => (names.length > 1 ? "them" : "it")
    if (problem.kind === "dangerous-role")
        return problem.members === undefined
            ? `The everyone role gives ${labelList(problem.permissions)} to every member. Remove ${them(problem.permissions)} from that role`
            : `${format.roleMention(problem.role.id)} gives ${labelList(problem.permissions)} to ${problem.members} members. Keep ${them(problem.permissions)} on a role only trusted staff hold`
    if (problem.kind === "antinuke-rank")
        return `Anti-nuke cannot stop members holding ${sentenceList(problem.roles.map((role) => format.roleMention(role.id)))}, which rank at or above NeonFlux. Move NeonFlux's role above them`
    if (problem.kind === "rights-limits")
        return `Bot-only staff rights have limits above the default for ${sentenceList([...problem.rights])}, so a hacked staff account can do more harm. Lower them with \`!mod rights limit\``
    if (problem.kind === "staff-permissions")
        return `The ${problem.staffClass} staff role ${format.roleMention(problem.role.id)} lacks ${labelList(problem.permissions)}, which its ${staffCommands[problem.staffClass]} commands need. Grant ${them(problem.permissions)} to the role`
    if (problem.kind === "security-log-public" && problem.feature === "reports")
        return `Members who are not staff can read ${format.channelMention(problem.channel.id)}, where member reports name who sent them. Restrict View channel to staff roles, or choose another channel with \`!report channel #channel\``
    if (problem.kind === "security-log-public")
        return `Security logs go to ${format.channelMention(problem.channel.id)}, which non-staff members can view. Restrict View channel on that channel to staff roles only or route security logs to a private staff channel`
    return (
        `Fluxer skips its verification level for members with any role, so ${sentenceList(problem.features.map((id) => features[id].name))} let${problem.features.length > 1 ? "" : "s"} members past it. ` +
        "If you rely on it, turn these off or set up rules verification with `!verify set`"
    )
}
/** One problem as a sentence that names its fix */
export function problemText(problem: SetupProblem) {
    if (problem.kind === "gateway")
        return `Connection: NeonFlux's connection to Fluxer is ${problem.state.toLowerCase()} and comes back on its own. If this lasts, tell the bot operator`
    if (isSafety(problem)) return `Safety: ${safetyText(problem)}`
    if (problem.kind === "deleted-roles") {
        const several = problem.roles.length > 1
        return `${featureName(problem.feature)}: The deleted role${several ? "s" : ""} ${sentenceList(problem.roles.map((role) => code(role.id)))} ${several ? "are" : "is"} still in its settings. Take ${several ? "them" : "it"} out`
    }
    return `${featureName(problem.feature)}: ${fixSentence(problem.kind === "permissions" ? { permissions: problem.permissions } : { roles: problem.roles.map((role) => role.id) })}`
}

const managerOnly = "Only the server owner or members with Manage community can run this check"
const reply = (context: BotEventContext<"messageCreate">, content: string) => replyText(context, content)
/** Up to five names and how many more, joined for a sentence */
const someNames = (names: readonly string[]) =>
    sentenceList(names.length > 5 ? [...names.slice(0, 4), `${names.length - 4} more`] : names)
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

/** Lines per !health permissions, !health safety and !recovery <area> page */
const DETAIL_PAGE = 10
/** The bot's permission problems as lines: Each missing permission with the features that need it, then each role it gives that ranks at or above its own */
function permissionLines(problems: readonly SetupProblem[]) {
    const needs = new Map<string, string[]>(),
        above = new Map<string, string[]>(),
        deleted = new Map<string, string[]>()
    const add = (map: Map<string, string[]>, key: string, name: string) => map.set(key, [...(map.get(key) ?? []), name])
    for (const problem of problems) {
        if (problem.kind === "permissions")
            for (const key of problem.permissions) add(needs, key, featureName(problem.feature))
        if (problem.kind === "hierarchy")
            for (const role of problem.roles) add(above, role.id, featureName(problem.feature))
        if (problem.kind === "deleted-roles")
            for (const role of problem.roles) add(deleted, role.id, featureName(problem.feature))
    }
    return {
        permissions: needs.size,
        roles: above.size,
        deleted: deleted.size,
        features: [
            ...new Set(
                problems.flatMap((problem) => (problem.kind === "permissions" ? [featureName(problem.feature)] : [])),
            ),
        ],
        lines: [
            ...[...needs].map(([key, names]) => `${labelList([key])}: ${names.join(", ")}`),
            ...[...above].map(
                ([id, names]) => `${format.roleMention(id)} ranks at or above NeonFlux's role: ${names.join(", ")}`,
            ),
            ...[...deleted].map(([id, names]) => `The role ${code(id)} was deleted: ${names.join(", ")}`),
        ],
    }
}

/**
 * !health: whether NeonFlux reaches its data service and Fluxer, and how many permissions, role order problems and safety warnings it found.
 * !health permissions and !health safety list them with their fixes, 10 at a time
 */
export function handleHealthCommand(
    store: SetupStore | undefined,
    serverId: string,
    prefix: string,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const manager = yield* readServerManagerAuthority(context.client, serverId, context.message.author.id)
        if (!manager) {
            yield* reply(context, manager === undefined ? managerReadFailed : managerOnly)
            return
        }
        const view = args[0],
            more = args[1] === "next"
        if (
            args.length > 2 ||
            (view !== undefined && view !== "permissions" && view !== "safety") ||
            (args.length === 2 && !more)
        ) {
            yield* reply(context, withPrefix("Use !health, !health permissions or !health safety", prefix))
            return
        }
        // Every read checks again, so next continues by page number
        const key = pageKey(serverId, context.message, "health", view),
            next = more ? nextPosition<number>(key) : 1
        if (next === undefined) {
            yield* reply(context, withPrefix(noNextPage(`!health ${view}`), prefix))
            return
        }
        const status = store
            ? yield* store.status(serverId).pipe(Effect.catch(() => Effect.succeed(undefined)))
            : undefined
        const problems = yield* readSetupProblems(context.client, serverId, status),
            missing = permissionLines(problems),
            safety = problems.filter(isSafety)
        // The website and !recovery show the latest check, so a problem fixed since then goes from both
        if (store && status)
            yield* store
                .record(serverId, problems.slice(0, SETUP_PROBLEM_LIMIT), {
                    unasked: true,
                    report: yield* botReport(context.client),
                })
                .pipe(Effect.ignore)
        if (view) {
            const lines = view === "permissions" ? missing.lines : safety.map(safetyText),
                pages = Math.max(1, Math.ceil(lines.length / DETAIL_PAGE)),
                page = Math.min(next, pages)
            rememberPosition(key, page < pages ? page + 1 : undefined)
            const fix = [
                missing.permissions ? "Grant these permissions to the NeonFlux role" : "",
                missing.roles ? "move the NeonFlux role above these roles" : "",
                missing.deleted ? "take the deleted roles out of the features named" : "",
            ]
                .filter(Boolean)
                .join(" and ")
            yield* replyCard(context, serverId, {
                title: view === "permissions" ? "Missing permissions" : "Safety warnings",
                description: withPrefix(
                    lines
                        .slice((page - 1) * DETAIL_PAGE, page * DETAIL_PAGE)
                        .join(view === "permissions" ? "\n" : "\n\n") ||
                        (view === "permissions"
                            ? status
                                ? "NeonFlux has the permissions and role position the features that are on need"
                                : "NeonFlux has the permissions needed to reply. Feature permissions and role position can't be checked without storage"
                            : status
                              ? "No safety warnings"
                              : "Safety can't be checked while NeonFlux can't reach its storage"),
                    prefix,
                ),
                fields: page < pages ? [["Next", code(`${prefix}health ${view} next`)]] : [],
                ...(view === "permissions" && fix
                    ? {
                          note: `${fix[0]!.toUpperCase()}${fix.slice(1)}${status ? "" : ". Feature permissions and role position can't be checked without storage"}`,
                      }
                    : {}),
            })
            return
        }
        const gateway = context.client.diagnostics().state
        const connection = !status
            ? store
                ? "NeonFlux can't reach its storage right now. Tell the bot operator"
                : "Storage is not set up on this NeonFlux yet, so features that save settings are unavailable. Tell the bot operator"
            : gateway !== "Connected"
              ? `NeonFlux's connection to Fluxer is ${gateway.toLowerCase()}. It reconnects on its own`
              : "OK"
        const permissions = [
            missing.permissions
                ? `Missing ${plural(missing.permissions, "permission")} used by ${plural(missing.features.length, "feature")}: ${someNames(missing.features)}`
                : "",
            missing.roles
                ? `${plural(missing.roles, "role")} NeonFlux gives ${missing.roles === 1 ? "ranks" : "rank"} at or above its own role`
                : "",
            missing.deleted
                ? `${plural(missing.deleted, "deleted role")} ${missing.deleted === 1 ? "is" : "are"} still in use`
                : "",
        ]
            .filter(Boolean)
            .join(". ")
        const views = [
            missing.lines.length ? code(`${prefix}health permissions`) : "",
            safety.length ? code(`${prefix}health safety`) : "",
        ].filter(Boolean)
        yield* replyCard(context, serverId, {
            title: "Health check",
            fields: [
                ["Connection", connection],
                [
                    "Permissions",
                    !status
                        ? permissions
                            ? `${permissions}. Feature permissions not checked without storage`
                            : "Replies OK. Feature permissions not checked without storage"
                        : permissions || "OK",
                ],
                [
                    "Safety",
                    !status
                        ? "Not checked without storage"
                        : safety.length
                          ? plural(safety.length, "warning")
                          : "No warnings",
                ],
            ],
            ...(views.length
                ? { note: `Send ${views.join(" or ")} to see ${views.length > 1 ? "each one" : "them"}` }
                : {}),
        })
    }).pipe(Effect.catch(() => reply(context, "NeonFlux's own permissions could not be read. Try again shortly")))
}

/** !setup: how many features are on and their names by state. !setup <feature>: one feature's state and its next step */
export function handleSetupCommand(
    store: SetupStore | undefined,
    serverId: string,
    prefix: string,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
    config?: BotConfig,
) {
    return Effect.gen(function* () {
        const manager = yield* readServerManagerAuthority(context.client, serverId, context.message.author.id)
        if (!manager) {
            yield* reply(context, manager === undefined ? managerReadFailed : managerOnly)
            return
        }
        if (!store) {
            yield* reply(context, notSetUp("The setup check"))
            return
        }
        const query = args.join(" "),
            id = query ? findFeature(query) : undefined
        if (query && !id) {
            yield* reply(
                context,
                `No feature called ${query}. ${withPrefix(`Send ${code("!setup")} to see them all`, prefix)}`,
            )
            return
        }
        const status = yield* store.status(serverId)
        if (id) {
            const page = dashboardUrl(config?.websiteUrl, serverId, config?.scope?.mode === "multi", id),
                feature = features[id],
                state = status.sections.find((row) => row.id === id)?.state ?? "off"
            // Only this feature's own permissions and roles. A failed read shows the state without them
            const problems =
                state === "off"
                    ? []
                    : (yield* readSetupProblems(
                          context.client,
                          serverId,
                          { ...status, sections: status.sections.filter((row) => row.id === id) },
                          false,
                      ).pipe(Effect.catch(() => Effect.succeed([] as SetupProblem[])))).filter(
                          (problem) =>
                              problem.kind === "permissions" ||
                              problem.kind === "hierarchy" ||
                              problem.kind === "deleted-roles",
                      )
            const next = state === "on" ? undefined : (state === "setup" && feature.setup) || feature.on
            const note = [
                ...(next ? [withPrefix(`Next: ${next}`, prefix)] : []),
                ...(page ? [`Dashboard: ${page}`] : []),
            ].join("\n")
            yield* replyCard(context, serverId, {
                title: feature.name,
                description:
                    state === "off"
                        ? "Off"
                        : state === "setup"
                          ? "On, but it needs a step before it works"
                          : problems.length
                            ? "On, but NeonFlux lacks what it needs"
                            : "On",
                ...(problems.length
                    ? { fields: [["What is missing", problems.map(problemText).join("\n\n")] as const] }
                    : {}),
                ...(note ? { note } : {}),
            })
            return
        }
        const names = (state: "on" | "setup" | "off") =>
            status.sections
                .filter((row) => row.state === state)
                .map((row) => features[row.id].name)
                .join(", ")
        yield* replyCard(context, serverId, {
            title: "Setup",
            description: `${status.sections.filter((row) => row.state !== "off").length} of ${status.sections.length} features are on`,
            fields: (
                [
                    ["On", names("on")],
                    ["Needs a step", names("setup")],
                    ["Off", names("off")],
                ] as const
            ).filter(([, value]) => value),
            note: withPrefix(
                `Send ${code("!setup <feature>")} to see how to set one up, for example ${code("!setup tickets")}. ${code("!health")} checks NeonFlux's permissions`,
                prefix,
            ),
        })
    }).pipe(Effect.catch(() => reply(context, "Setup progress is unavailable right now. Try again shortly")))
}

type RecoveryEntry = RecoveryInbox["entries"][number]
type Area = RecoverySource | "setup" | "permissions"
// The areas !recovery sorts its entries into, each named by its word. Features that need a step and the latest permission check have their own
const areas: Record<Area, string> = {
    setup: "Setup",
    permissions: "Permissions",
    defcon: "DEFCON",
    publishing: "Publishing",
    schedules: "Scheduled posts",
    events: "Events",
    suggestions: "Suggestions",
    roles: "Roles",
    temproles: "Temporary roles",
    tickets: "Tickets",
    cleanup: "Message cleanup",
    greetings: "Welcome and goodbye",
    milestones: "Birthdays and anniversaries",
    logs: "Metadata logs",
    helpdesk: "Help desk",
    youtube: "YouTube alerts",
    twitch: "Twitch alerts",
    lockdown: "Lockdown",
    antinuke: "Anti-nuke",
    jail: "Jail",
    rights: "Bot-only rights",
    feeds: "Bluesky and X feeds",
    counters: "Counter channels",
    boards: "Boards",
    sticky: "Sticky messages",
    giveaways: "Giveaways",
    removals: "Role removals",
}
const areaOf = (entry: RecoveryEntry): Area =>
    entry.kind === "work" ? entry.source : entry.kind === "setup" ? "permissions" : "setup"
/** The area a word or name means, in any case and in singular or plural: Its word, its name or the name's first word, or a feature word that names it, such as welcome */
function findArea(query: string) {
    const word = squash(query),
        same = (known: string) => known === word || known === `${word}s` || `${known}s` === word
    const area = (Object.keys(areas) as Area[]).find((id) =>
            [id, squash(areas[id]), squash(areas[id].split(" ")[0]!)].some(same),
        ),
        feature = area ? undefined : findFeature(query)
    return area ?? (feature && feature in areas ? (feature as Area) : undefined)
}
const when = (at: number | undefined) => (at === undefined ? "Now" : ago(at))
/** One recovery inbox entry on one line: when and what happened. The backend writes members, roles and channels as mentions */
export function recoveryLine(entry: RecoveryEntry) {
    if (entry.kind === "feature") return `Now: ${features[entry.feature].name}: on, but it needs a step before it works`
    if (entry.kind === "setup") return `${when(entry.at)}: ${problemText(entry.problem)}`
    return `${when(entry.at)}: ${entry.summary}`
}
/** The step that resolves a recovery inbox entry. A permission problem names its own fix */
export function recoveryFix(entry: RecoveryEntry) {
    if (entry.kind === "feature") return features[entry.feature].setup ?? features[entry.feature].on
    return entry.kind === "setup" ? `${code("!health")} checks again once it is fixed` : entry.next
}
/**
 * !recovery: how many entries need attention in each area. !recovery <area> [next]: that area's entries, 10 at a time, with their fix when they share one.
 * !recovery <area> <number>: one entry with its fix
 */
export function handleRecoveryCommand(
    store: SetupStore | undefined,
    serverId: string,
    prefix: string,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const manager = yield* readServerManagerAuthority(context.client, serverId, context.message.author.id)
        if (!manager) {
            yield* reply(
                context,
                manager === undefined
                    ? managerReadFailed
                    : "Only the server owner or members with Manage community can read the recovery inbox",
            )
            return
        }
        const last = args.at(-1),
            more = last === "next",
            number = last !== undefined && /^[1-9]\d{0,2}$/.test(last) ? Number(last) : undefined
        const query = args.slice(0, more || number !== undefined ? -1 : undefined).join(" "),
            help = query.toLowerCase() === "help",
            area = query && !help ? findArea(query) : undefined
        if (!area && args.length) {
            yield* reply(
                context,
                withPrefix(
                    `${query && !help ? `No area called ${query}. ` : ""}Send !recovery to see what needs attention, then !recovery <area> to see one area`,
                    prefix,
                ),
            )
            return
        }
        if (!store) {
            yield* reply(context, notSetUp("The recovery inbox"))
            return
        }
        // The inbox is read again for every reply, so next continues by page number. Stopped role removals continue by
        // when the last one shown started, since they page past the inbox's newest 10
        const key = pageKey(serverId, context.message, "recovery", area),
            next = more ? nextPosition<number | { page: number; before: number }>(key) : 1
        if (next === undefined) {
            yield* reply(context, withPrefix(noNextPage(`!recovery ${area}`), prefix))
            return
        }
        const inbox =
            area === "removals"
                ? yield* store.recovery(serverId, typeof next === "number" ? Number.MAX_SAFE_INTEGER : next.before)
                : yield* store.recovery(serverId)
        if (!area) {
            if (!inbox.entries.length) {
                yield* replyCard(context, serverId, { title: "Recovery inbox", description: "Nothing needs attention" })
                return
            }
            const counts = new Map<Area, number>(),
                total = inbox.entries.length,
                moreRemovals = inbox.nextRemovalsBefore !== undefined
            for (const entry of inbox.entries) counts.set(areaOf(entry), (counts.get(areaOf(entry)) ?? 0) + 1)
            yield* replyCard(context, serverId, {
                title: "Recovery inbox",
                description: `${total}${inbox.truncated || moreRemovals || inbox.cut ? " or more things need" : total === 1 ? " thing needs" : " things need"} attention\n\n${[...counts].map(([id, count]) => `${areas[id]}: ${count}${id === "removals" && moreRemovals ? " or more" : ""}`).join("\n")}\n`,
                note: withPrefix(
                    `Send ${code("!recovery <area>")} to see one, for example ${code(`!recovery ${counts.keys().next().value}`)}`,
                    prefix,
                ),
            })
            return
        }
        const entries = inbox.entries.filter((entry) => areaOf(entry) === area),
            title = `Recovery inbox: ${areas[area]}`
        if (number !== undefined) {
            const entry = entries[number - 1]
            if (entry)
                yield* replyCard(context, serverId, {
                    title,
                    description: withPrefix(recoveryLine(entry), prefix),
                    fields: [["Next step", withPrefix(recoveryFix(entry), prefix)]],
                })
            else
                yield* reply(
                    context,
                    withPrefix(
                        area === "removals" && inbox.nextRemovalsBefore !== undefined
                            ? `Send !recovery ${area} to list ${areas[area].toLowerCase()} past the first ${entries.length}, each with its next step`
                            : entries.length
                              ? `${areas[area]} has ${entries.length === 1 ? "1 entry" : `${entries.length} entries`}. Send !recovery ${area} to see ${entries.length === 1 ? "it" : "them"}`
                              : `Nothing in ${areas[area]} needs attention`,
                        prefix,
                    ),
                )
            return
        }
        // Each page of stopped role removals comes from the backend, and each names its own next step, since they differ by panel
        if (area === "removals") {
            const page = typeof next === "number" ? 1 : next.page,
                following = inbox.nextRemovalsBefore
            rememberPosition(key, following !== undefined ? { page: page + 1, before: following } : undefined)
            yield* replyCard(context, serverId, {
                title,
                description: entries.length
                    ? withPrefix(
                          entries
                              .map(
                                  (entry, index) =>
                                      `${(page - 1) * DETAIL_PAGE + index + 1}. ${recoveryLine(entry)}. ${recoveryFix(entry)}`,
                              )
                              .join("\n"),
                          prefix,
                      )
                    : "Nothing needs attention",
                fields: following !== undefined ? [["Next", code(`${prefix}recovery ${area} next`)]] : [],
            })
            return
        }
        const pages = Math.max(1, Math.ceil(entries.length / DETAIL_PAGE)),
            page = Math.min(next as number, pages),
            shown = entries.slice((page - 1) * DETAIL_PAGE, page * DETAIL_PAGE)
        rememberPosition(key, page < pages ? page + 1 : undefined)
        if (!shown.length) {
            yield* replyCard(context, serverId, { title, description: "Nothing needs attention" })
            return
        }
        // Entries that share one fix, such as channels that need the same permissions, name it once
        const fixes = [...new Set(shown.map(recoveryFix))]
        yield* replyCard(context, serverId, {
            title,
            description: withPrefix(
                shown
                    .map((entry, index) => `${(page - 1) * DETAIL_PAGE + index + 1}. ${recoveryLine(entry)}`)
                    .join("\n"),
                prefix,
            ),
            fields: page < pages ? [["Next", code(`${prefix}recovery ${area} next`)]] : [],
            note: withPrefix(
                fixes.length === 1
                    ? `Next step: ${fixes[0]}`
                    : `Send ${code(`!recovery ${area} <number>`)} to see how to fix one`,
                prefix,
            ),
        })
    }).pipe(Effect.catch(() => reply(context, "The recovery inbox is unavailable right now. Try again shortly")))
}

/** The dashboard's permission check: Answers a waiting request from the website with the bot's own reads */
export function processSetupCheckPass(store: SetupStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        if (!(yield* store.ready(serverId)).queued) return
        const problems = yield* readSetupProblems(client, serverId, yield* store.status(serverId))
        yield* store.record(serverId, problems.slice(0, SETUP_PROBLEM_LIMIT), { report: yield* botReport(client) })
    })
}
