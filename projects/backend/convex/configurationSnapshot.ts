import { Schema } from "effect"
import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"
import type { DashboardConfigurationCursors, DashboardConfigurationDataMap } from "../dashboard-contracts.js"
import type { QueryCtx } from "./_generated/server.js"
import { configurationCursor, configurationCursorKey } from "./configurationCursor.ts"
import { definition } from "./responses.ts"
import { MAX_DEFINITIONS } from "./responseDomain.ts"
import { config, publicRule, readSettings } from "./moderationStore.ts"
import { publicDraft, publicPost } from "./publishing.ts"
import { defaultGreetings } from "./greetingsDomain.ts"
import { defaultTickets } from "./ticketDomain.ts"
import { categoryPanel, publicPanel } from "./tickets.ts"
import { defaultLevelingSettings, levelingRewardMode } from "./levelingDomain.ts"
import { milestoneSettings, publicMilestoneRoute } from "./milestonesStore.ts"
import { publicSuggestion, publicSuggestionSettings, suggestionSettings } from "./suggestionsStore.ts"
import { cleanupSettings, publicCleanupPolicy, publicCleanupSettings } from "./cleanupStore.ts"
import { eventResume, eventSettings, liveOccurrences, publicEvent } from "./eventsStore.ts"
import { CIVIL_WINDOW } from "@neonflux/contracts/civil"
import { scheduleSettings, publicSchedule, recentScheduleDeliveries, upcomingSchedule } from "./schedulesStore.ts"
import { publicVoiceGenerator, readVoiceGenerators, readVoiceRooms } from "./voice.ts"
import { readCommandRules } from "./commandRules.ts"
import { decode, fail } from "./validation.ts"
import { publicNickname, readGeneral } from "./generalSettings.ts"
import { configurationRevision } from "./configurationRevision.ts"
import { readRolePicker } from "./rolePickerStore.ts"
import { readAccess } from "./memberAccess.ts"
import { ROLE_PICKER_FEATURE } from "./rolePickerDomain.ts"
import { publicSticky, readStickies } from "./sticky.ts"
import { publicSidebarLink, readSidebarLink } from "./sidebar.ts"
import { publicTemporaryGrant, readTemporaryRoleSettings } from "./temporaryRolesStore.ts"
import { lfgView } from "./lfg.ts"
import { publicAlerts, publicInviteList, readAlerts } from "./alerts.ts"
import { antiNukeView } from "./antiNuke.ts"
import { jailView } from "./jailStore.ts"
import { rightsView } from "./rights.ts"
import { lockdownStatus } from "./lockdownStore.ts"
import { publicHelpDesk, publicHelpDeskAnswer, readHelpDesk, readHelpDeskAnswers } from "./helpDesk.ts"
import { readOnboarding } from "./onboardingStore.ts"
import { recentOnboarded } from "./analytics.ts"
import { publicMetadataSettings, securityLogChannels } from "./metadataLogsStore.ts"
import { presetPlans } from "./presets.ts"
import { readShowcaseSettings } from "./showcases.ts"
import { SHOWCASE_FEATURE } from "./showcasesDomain.ts"
import { readProfileSettings } from "./profiles.ts"
import { PROFILE_FEATURE } from "./profilesDomain.ts"
import { youtubeView } from "./youtubeStore.ts"
import { twitchView } from "./twitchStore.ts"
import { feedView } from "./feedStore.ts"
import { boardView } from "./boardsStore.ts"
import { counterView } from "./countersStore.ts"
import { linkPreviewView } from "./linkPreviews.ts"
import { readReminderSettings } from "./remindersStore.ts"
import { GIVEAWAY_VIEW, type GiveawayView } from "@neonflux/contracts/giveaways"
import {
    giveawayAuditView,
    newestGiveaways,
    publicGiveaway,
    readGiveawaySettings,
    runningGiveaways,
} from "./giveawaysStore.ts"

// Website page cursors, one per list. configurationCursorKey checks each against its server, family and list
const Cursors = Schema.Struct(
    Object.fromEntries(
        [
            "rules",
            "watchlist",
            "drafts",
            "posts",
            "categories",
            "suggestions",
            "policies",
            "events",
            "schedules",
            "giveaways",
        ].map((list) => [list, Schema.optionalKey(Schema.String)]),
    ),
)
const AUDIT_LIST_ROWS = 1000
/**
 * The entries of long lists that an operation names, by their key. The audit log reads only these entries of such a list, so a
 * change anywhere in a list of any length reaches its Details. A create names the number it is about to take
 */
export type AuditFocus = {
    rules?: string[]
    watchlist?: string[]
    definitions?: Array<readonly [string, string]>
    drafts?: Array<readonly [string, string]>
    posts?: number[]
    policies?: string[]
    events?: number[]
    schedules?: number[]
    suggestions?: number[]
    ticketCategories?: string[]
    giveaways?: number[]
    grants?: boolean
}
// The rows of the given keys that exist, read one by one through the list's own index
async function keyed<K, T>(keys: readonly K[], read: (key: K) => Promise<T | null>): Promise<T[]> {
    const rows: Array<T | null> = await Promise.all(keys.map(read))
    return rows.filter((row): row is T => row !== null)
}
export async function configurationData(
    ctx: QueryCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    cursors: DashboardConfigurationCursors = {},
    // The audit log reads every list whole, up to AUDIT_LIST_ROWS rows, so its before and after views of a longer list
    // differ only by the change, and reads the entries focus names instead where the operation names them. The website reads pages
    whole = false,
    focus: AuditFocus = {},
) {
    decode(Cursors, cursors, "Invalid configuration cursor")
    const nextCursors: DashboardConfigurationCursors = {},
        size = whole ? AUDIT_LIST_ROWS : 20
    const key = (collection: keyof DashboardConfigurationCursors) => {
        const result = configurationCursorKey(`${serverId}:${family}:${collection}`, cursors[collection])
        if (
            result !== undefined &&
            typeof result !==
                (["events", "schedules", "giveaways", "suggestions", "posts"].includes(collection)
                    ? "number"
                    : "string")
        )
            fail(400, "Invalid configuration cursor key")
        return result
    }
    const page = <T>(
        collection: keyof DashboardConfigurationCursors,
        result: T[],
        last: (row: T) => string | number,
    ) => {
        if (result.length > size)
            nextCursors[collection] = configurationCursor(
                `${serverId}:${family}:${collection}`,
                last(result[size - 1]!),
            )
        return result.slice(0, size)
    }
    let data: DashboardConfigurationDataMap[DashboardConfigurationFamily]
    switch (family) {
        case "responses": {
            const [row, rows] = await Promise.all([
                ctx.db
                    .query("responseSettings")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId))
                    .unique(),
                focus.definitions
                    ? keyed(focus.definitions, ([kind, name]) =>
                          ctx.db
                              .query("responseDefinitions")
                              .withIndex("by_server_kind_name", (q) =>
                                  q
                                      .eq("serverId", serverId)
                                      .eq("kind", kind as "custom")
                                      .eq("name", name),
                              )
                              .unique(),
                      )
                    : // A server keeps at most MAX_DEFINITIONS, so one unpaged list gives each kind's section all of its own
                      ctx.db
                          .query("responseDefinitions")
                          .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId))
                          .take(MAX_DEFINITIONS),
            ])
            data = {
                settings: { customEnabled: row?.customEnabled ?? false, autoEnabled: row?.autoEnabled ?? false },
                definitions: rows.map(definition),
            }
            break
        }
        case "moderation": {
            const [row, ruleRows, watchlistRows] = await Promise.all([
                readSettings(ctx, serverId),
                focus.rules
                    ? keyed(focus.rules, (name) =>
                          ctx.db
                              .query("automodRules")
                              .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", name))
                              .unique(),
                      )
                    : ctx.db
                          .query("automodRules")
                          .withIndex("by_server_name", (q) =>
                              key("rules") === undefined
                                  ? q.eq("serverId", serverId)
                                  : q.eq("serverId", serverId).gt("name", key("rules") as string),
                          )
                          .take(size + 1),
                focus.watchlist
                    ? keyed(focus.watchlist, (userId) =>
                          ctx.db
                              .query("securityWatchlist")
                              .withIndex("by_server_user", (q) => q.eq("serverId", serverId).eq("userId", userId))
                              .unique(),
                      )
                    : ctx.db
                          .query("securityWatchlist")
                          .withIndex("by_server_user", (q) =>
                              key("watchlist") === undefined
                                  ? q.eq("serverId", serverId)
                                  : q.eq("serverId", serverId).gt("userId", key("watchlist") as string),
                          )
                          .take(size + 1),
            ])
            data = {
                settings: config(row),
                privateDataRoleId: row?.privateDataRoleId ?? null,
                rules: (focus.rules ? ruleRows : page("rules", ruleRows, (r) => r.name)).map(publicRule),
                watchlist: (focus.watchlist ? watchlistRows : page("watchlist", watchlistRows, (r) => r.userId)).map(
                    ({ userId, reason, createdAt, expiresAt }) => ({
                        userId,
                        reason,
                        createdAt,
                        ...(expiresAt !== undefined ? { expiresAt } : {}),
                    }),
                ),
            }
            break
        }
        case "publishing": {
            const row = await ctx.db
                    .query("publishingSettings")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId))
                    .unique(),
                after = key("drafts") as string | undefined,
                [afterKind, afterName] = (after ?? "draft:").split(":")
            let rows = [] as import("./_generated/dataModel.js").Doc<"publishingDrafts">[]
            if (focus.drafts)
                rows = await keyed(focus.drafts, ([kind, name]) =>
                    ctx.db
                        .query("publishingDrafts")
                        .withIndex("by_server_kind_name", (q) =>
                            q
                                .eq("serverId", serverId)
                                .eq("kind", kind as "draft")
                                .eq("name", name),
                        )
                        .unique(),
                )
            else
                for (const kind of ["draft", "template"] as const) {
                    if (afterKind === "template" && kind === "draft") continue
                    const names = kind === afterKind ? afterName : undefined
                    rows.push(
                        ...(await ctx.db
                            .query("publishingDrafts")
                            .withIndex("by_server_kind_name", (q) =>
                                names
                                    ? q.eq("serverId", serverId).eq("kind", kind).gt("name", names)
                                    : q.eq("serverId", serverId).eq("kind", kind),
                            )
                            .take(size + 1 - rows.length)),
                    )
                    if (rows.length > size) break
                }
            const beforePostNo = key("posts") as number | undefined
            const postRows = focus.posts
                ? await keyed(focus.posts, (postNo) =>
                      ctx.db
                          .query("publishingPosts")
                          .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", postNo))
                          .unique(),
                  )
                : whole
                  ? undefined
                  : page(
                        "posts",
                        await ctx.db
                            .query("publishingPosts")
                            .withIndex("by_server_post", (q) =>
                                beforePostNo === undefined
                                    ? q.eq("serverId", serverId)
                                    : q.eq("serverId", serverId).lt("postNo", beforePostNo),
                            )
                            .order("desc")
                            .take(size + 1),
                        (row) => row.postNo,
                    )
            data = {
                settings: { enabled: row?.enabled ?? false },
                drafts: page("drafts", rows, (row) => `${row.kind}:${row.name}`).map(publicDraft),
                ...(postRows ? { posts: await Promise.all(postRows.map((postRow) => publicPost(ctx, postRow))) } : {}),
            }
            break
        }
        case "greetings":
            data = {
                settings:
                    (
                        await ctx.db
                            .query("greetingSettings")
                            .withIndex("by_server", (q) => q.eq("serverId", serverId))
                            .unique()
                    )?.config ?? defaultGreetings(),
            }
            break
        case "tickets": {
            const categories = (
                whole
                    ? await keyed(focus.ticketCategories ?? [], (name) =>
                          ctx.db
                              .query("ticketCategories")
                              .withIndex("by_name", (q) => q.eq("serverId", serverId).eq("config.name", name))
                              .unique(),
                      )
                    : page(
                          "categories",
                          await ctx.db
                              .query("ticketCategories")
                              .withIndex("by_name", (q) =>
                                  key("categories") === undefined
                                      ? q.eq("serverId", serverId)
                                      : q.eq("serverId", serverId).gt("config.name", key("categories") as string),
                              )
                              .take(size + 1),
                          (row) => row.config.name,
                      )
            ).map((row) => row.config)
            const panelRows = await keyed(
                whole ? (focus.ticketCategories ?? []) : categories.map((category) => category.name),
                (categoryName) => categoryPanel(ctx, serverId, categoryName),
            )
            data = {
                settings:
                    (
                        await ctx.db
                            .query("ticketSettings")
                            .withIndex("by_server", (q) => q.eq("serverId", serverId))
                            .unique()
                    )?.config ?? defaultTickets(),
                // A server may have any number of categories, so the audit log reads only the one a change names, or none
                // for a settings change
                categories,
                panels: panelRows.map(publicPanel),
            }
            break
        }
        case "leveling": {
            const config =
                (
                    await ctx.db
                        .query("levelingSettings")
                        .withIndex("by_server", (q) => q.eq("serverId", serverId))
                        .unique()
                )?.config ?? defaultLevelingSettings()
            data = { settings: { ...config, rewardMode: levelingRewardMode(config) } }
            break
        }
        case "milestones": {
            const row = await milestoneSettings(ctx, serverId)
            data = {
                settings: {
                    enabled: row?.enabled ?? false,
                    revision: row?.revision ?? 1,
                    activatedAt: row?.activatedAt ?? 0,
                },
                routes: (
                    await ctx.db
                        .query("milestoneRoutes")
                        .withIndex("by_kind", (q) => q.eq("serverId", serverId))
                        .take(2)
                )
                    .filter((row) => row.configured)
                    .map(publicMilestoneRoute),
            }
            break
        }
        case "suggestions": {
            const beforeNo = key("suggestions") as number | undefined
            const suggestionRows = focus.suggestions
                ? await keyed(focus.suggestions, (suggestionNo) =>
                      ctx.db
                          .query("suggestions")
                          .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("suggestionNo", suggestionNo))
                          .unique(),
                  )
                : whole
                  ? undefined
                  : page(
                        "suggestions",
                        await ctx.db
                            .query("suggestions")
                            .withIndex("by_number", (q) =>
                                beforeNo === undefined
                                    ? q.eq("serverId", serverId)
                                    : q.eq("serverId", serverId).lt("suggestionNo", beforeNo),
                            )
                            .order("desc")
                            .take(size + 1),
                        (row) => row.suggestionNo,
                    )
            data = {
                settings: publicSuggestionSettings(await suggestionSettings(ctx, serverId)),
                ...(suggestionRows
                    ? { suggestions: suggestionRows.filter((row) => !row.forgetting).map(publicSuggestion) }
                    : {}),
            }
            break
        }
        case "cleanup": {
            const [row, policyRows] = await Promise.all([
                cleanupSettings(ctx, serverId),
                focus.policies
                    ? keyed(focus.policies, (channelId) =>
                          ctx.db
                              .query("cleanupPolicies")
                              .withIndex("by_channel", (q) => q.eq("serverId", serverId).eq("channelId", channelId))
                              .unique(),
                      )
                    : ctx.db
                          .query("cleanupPolicies")
                          .withIndex("by_channel", (q) =>
                              key("policies") === undefined
                                  ? q.eq("serverId", serverId)
                                  : q.eq("serverId", serverId).gt("channelId", key("policies") as string),
                          )
                          .take(size + 1),
            ])
            data = {
                settings: publicCleanupSettings(row),
                policies: (focus.policies ? policyRows : page("policies", policyRows, (r) => r.channelId)).map(
                    publicCleanupPolicy,
                ),
            }
            break
        }
        case "events": {
            const row = await eventSettings(ctx, serverId),
                now = Date.now()
            const eventRows = focus.events
                ? await keyed(focus.events, (eventNo) =>
                      ctx.db
                          .query("events")
                          .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("eventNo", eventNo))
                          .unique(),
                  )
                : page(
                      "events",
                      await ctx.db
                          .query("events")
                          .withIndex("by_number", (q) =>
                              key("events") === undefined
                                  ? q.eq("serverId", serverId)
                                  : q.eq("serverId", serverId).gt("eventNo", key("events") as number),
                          )
                          .take(size + 1),
                      (row) => row.eventNo,
                  )
            data = {
                settings: {
                    enabled: row?.enabled ?? false,
                    revision: row?.revision ?? 1,
                    threads: row?.threads ?? false,
                    mentions: row?.mentions ?? true,
                },
                events: await Promise.all(
                    eventRows.map(async (eventRow) => {
                        const base = { ...publicEvent(eventRow), ...eventResume(eventRow, now) }
                        if (whole) return base
                        const occurrences = (await liveOccurrences(ctx, eventRow))
                            .filter((occ) => occ.date.endsAt > now)
                            .slice(0, CIVIL_WINDOW)
                            .map((occ) => ({
                                occurrenceNo: occ.occurrenceNo,
                                localMinute: occ.date.localMinute,
                                startsAt: occ.date.startsAt,
                                endsAt: occ.date.endsAt,
                                offsetMinutes: occ.date.offsetMinutes,
                                state: occ.state,
                                going: occ.going,
                                waitlisted: occ.waitlisted,
                            }))
                        return { ...base, occurrences }
                    }),
                ),
            }
            break
        }
        case "schedules": {
            const row = await scheduleSettings(ctx, serverId)
            data = {
                settings: {
                    enabled: row?.enabled ?? false,
                    revision: row?.revision ?? 1,
                    activatedAt: row?.activatedAt ?? 0,
                },
                // Each schedule lists its stored dates that have not come due
                schedules: await Promise.all(
                    (focus.schedules
                        ? await keyed(focus.schedules, (scheduleNo) =>
                              ctx.db
                                  .query("schedules")
                                  .withIndex("by_number", (q) =>
                                      q.eq("serverId", serverId).eq("scheduleNo", scheduleNo),
                                  )
                                  .unique(),
                          )
                        : page(
                              "schedules",
                              await ctx.db
                                  .query("schedules")
                                  .withIndex("by_number", (q) =>
                                      key("schedules") === undefined
                                          ? q.eq("serverId", serverId)
                                          : q.eq("serverId", serverId).gt("scheduleNo", key("schedules") as number),
                                  )
                                  .take(size + 1),
                              (row) => row.scheduleNo,
                          )
                    ).map(async (row) => {
                        const base = publicSchedule(row, await upcomingSchedule(ctx, row, Date.now()))
                        if (whole) return base
                        const deliveries = (await recentScheduleDeliveries(ctx, row)).map((delivery) => ({
                            occurrenceNo: delivery.occurrenceNo,
                            localMinute: delivery.localMinute,
                            dueAt: delivery.dueAt,
                            state: delivery.state,
                            ...(delivery.reason ? { reason: delivery.reason } : {}),
                        }))
                        return { ...base, deliveries }
                    }),
                ),
            }
            break
        }
        case "nickname":
            data = {
                settings: publicNickname(
                    await readGeneral(ctx, serverId),
                    await configurationRevision(ctx, serverId, "nickname"),
                ),
            }
            break
        case "voice":
            data = {
                generators: (await readVoiceGenerators(ctx, serverId)).map(publicVoiceGenerator),
                rooms: (await readVoiceRooms(ctx, serverId)).length,
            }
            break
        case "commandrules":
            data = { rules: await readCommandRules(ctx, serverId) }
            break
        case "rolepicker":
            data = {
                settings: await readRolePicker(ctx, serverId),
                access: await readAccess(ctx, serverId, ROLE_PICKER_FEATURE),
            }
            break
        case "sticky":
            data = { stickies: (await readStickies(ctx, serverId)).map(publicSticky) }
            break
        case "sidebar": {
            const row = await readSidebarLink(ctx, serverId)
            data = { link: row ? publicSidebarLink(row) : null }
            break
        }
        case "memberlist":
            data = {}
            break
        case "onboarding":
            data = { settings: await readOnboarding(ctx, serverId), completions: await recentOnboarded(ctx, serverId) }
            break
        case "presets":
            data = { presets: await presetPlans(ctx, serverId) }
            break
        case "showcase":
            data = {
                settings: await readShowcaseSettings(ctx, serverId),
                access: await readAccess(ctx, serverId, SHOWCASE_FEATURE),
            }
            break
        case "profile":
            data = {
                settings: await readProfileSettings(ctx, serverId),
                access: await readAccess(ctx, serverId, PROFILE_FEATURE),
            }
            break
        case "temproles": {
            const [settingsRow, grants] = await Promise.all([
                readTemporaryRoleSettings(ctx, serverId),
                focus.grants === false
                    ? Promise.resolve([])
                    : ctx.db
                          .query("temporaryRoleGrants")
                          .withIndex("by_server_end", (q) => q.eq("serverId", serverId))
                          .take(101),
            ])
            data = {
                settings: settingsRow,
                grants: grants.slice(0, 100).map(publicTemporaryGrant),
                more: grants.length > 100,
            }
            break
        }
        case "alerts": {
            const row = await readAlerts(ctx, serverId)
            const logs = await ctx.db
                .query("metadataLogSettings")
                .withIndex("by_server", (q) => q.eq("serverId", serverId))
                .unique()
            data = {
                settings: publicAlerts(row),
                invites: publicInviteList(row),
                channelIds: securityLogChannels(logs && publicMetadataSettings(logs)),
            }
            break
        }
        case "helpdesk":
            data = {
                settings: publicHelpDesk(await readHelpDesk(ctx, serverId)),
                answers: (await readHelpDeskAnswers(ctx, serverId)).map(publicHelpDeskAnswer),
            }
            break
        case "lfg":
            data = await lfgView(ctx, serverId)
            break
        case "youtube":
            data = await youtubeView(ctx, serverId)
            break
        case "twitch":
            data = await twitchView(ctx, serverId)
            break
        case "lockdown":
            data = await lockdownStatus(ctx, serverId)
            break
        case "antinuke":
            data = await antiNukeView(ctx, serverId)
            break
        case "jail":
            data = await jailView(ctx, serverId)
            break
        case "rights":
            data = await rightsView(ctx, serverId)
            break
        case "feeds":
            data = await feedView(ctx, serverId)
            break
        case "links":
            data = await linkPreviewView(ctx, serverId)
            break
        case "reminders":
            data = { settings: await readReminderSettings(ctx, serverId) }
            break
        case "giveaways": {
            // Only the audit log and the export read this whole, and neither is a dashboard view
            if (whole) {
                data = (await giveawayAuditView(ctx, serverId, focus.giveaways ?? [])) as unknown as GiveawayView
                break
            }
            const beforeNo = key("giveaways") as number | undefined
            const rows = await newestGiveaways(ctx, serverId, GIVEAWAY_VIEW + 1, beforeNo)
            const shown = rows.length > GIVEAWAY_VIEW ? rows.slice(0, GIVEAWAY_VIEW) : rows
            if (rows.length > GIVEAWAY_VIEW)
                nextCursors.giveaways = configurationCursor(`${serverId}:${family}:giveaways`, shown.at(-1)!.giveawayNo)
            data = {
                settings: await readGiveawaySettings(ctx, serverId),
                running: (await runningGiveaways(ctx, serverId)).length,
                giveaways: await Promise.all(shown.map((row) => publicGiveaway(ctx, row))),
            }
            break
        }
        case "counters":
            data = await counterView(ctx, serverId)
            break
        case "boards":
            data = await boardView(ctx, serverId)
            break
    }
    return { data, nextCursors }
}
