import type { Appeal, AppealCaseSummary } from "@neonflux/contracts/appeal"
import { altGuardSettings, probationSettings, reportSettings, warningLimit } from "@neonflux/contracts/moderation"
import type {
    AutomodAction,
    AutomodRule,
    AutomodRulePatch,
    AutomodRuleType,
    ModerationActionType,
    ModerationCase,
    ModerationCorrection,
    ModerationManageOperation,
    ModerationManageResult,
    ModerationMessage,
    ModerationQueryResult,
    ModerationSettings,
    ProviderObservation,
    SecurityIncidentKind,
    SecurityRecovery,
    StaffClass,
} from "@neonflux/contracts/moderation"
import { format, links } from "@neontechspace/fluxerly/effect"
import { ago, at, clip, code, duration, onOff, type Card } from "./reply-style.ts"

/** The full text of a safety command staff type, such as !mod show <case>, with the prefix and server option the reply needs */
export type SafetyCommandText = (feature: string, rest: string) => string
/** Which settings a status reply shows. Each command shows its own feature, honeypots their channels and diagnose the protections behind DEFCON */
export type SettingsView = "mod" | "logs" | "automod" | "security" | "defcon" | "appeal" | "honeypots" | "diagnose"
type Field = readonly [string, string]

export const actionNames: Record<ModerationActionType, string> = {
    log: "Log only",
    warn: "Warning",
    kick: "Kick",
    ban: "Ban",
    unban: "Unban",
    timeout: "Timeout",
    untimeout: "Timeout removal",
    delete: "Message deletion",
    purge: "Purge",
    slowmode: "Slowmode",
    lock: "Lock",
    unlock: "Unlock",
    quarantine: "Quarantine",
    release: "Release",
    jail: "Jail",
    unjail: "Unjail",
}
const outcomeWords: Record<ModerationCase["outcome"], string> = {
    pending: "in progress",
    succeeded: "done",
    failed: "failed",
    uncertain: "not confirmed yet",
}
const deliveryWords: Record<Exclude<ModerationCase["logOutcome"], "none" | "sent">, string> = {
    pending: "still sending",
    failed: "failed",
    uncertain: "not confirmed",
}
const incidentNames: Record<SecurityIncidentKind, string> = {
    "join-burst": "Join burst",
    honeypot: "Honeypot",
    watchlist: "Watchlist",
    "alt-guard": "Alt guard",
    probation: "New-member probation",
    "raid-wave": "Raid wave",
}
const staffNames: Record<StaffClass, string> = {
    moderation: "Moderators",
    cases: "Case readers",
    automod: "Automod staff",
    security: "Security staff",
    appeals: "Appeal reviewers",
}
const defconMeaning = {
    3: "Normal operation",
    2: "Staff commands and private appeals only",
    1: "Only critical owner and Administrator controls",
} as const
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`
/** How many channels or roles a reply names before it counts the rest. A list may hold a server's every channel or role, one reply
 * must fit Fluxer's message length, and the dashboard lists them all */
const SHOWN_MENTIONS = 20
const mentions = (ids: readonly string[], mention: (id: string) => string, empty: string) =>
    ids.length
        ? `${ids.slice(0, SHOWN_MENTIONS).map(mention).join(", ")}${ids.length > SHOWN_MENTIONS ? ` and ${ids.length - SHOWN_MENTIONS} more` : ""}`
        : empty
const staff = (ids: readonly string[]) => mentions(ids, format.roleMention, "Owner and Administrators only")
const mode = (value: "dry-run" | "enforce") => (value === "enforce" ? "Enforcing" : "Watch only")
/** A case's reason as staff and members read it. An action may be taken without one */
export const reasonText = (reason: string) => reason || "No reason given"
/** A field shown only when its condition holds. Its value is read only then */
const field = (condition: unknown, label: string, value: () => string): Field[] => (condition ? [[label, value()]] : [])

/** A case's result. One whose outcome is unknown names the command that checks it, until a check could not tell either */
export const caseResult = (
    value: Pick<ModerationCase, "caseNo" | "outcome" | "observation">,
    command: SafetyCommandText,
) =>
    value.outcome === "uncertain" && value.observation
        ? "Not confirmed. The last check could not tell whether it happened"
        : value.outcome === "uncertain"
          ? `Not confirmed yet. Run ${code(command("mod", `recover ${value.caseNo}`))} to check it`
          : outcomeWords[value.outcome].replace(/^./, (letter) => letter.toUpperCase())
const subject = (value: { targetId?: string; channelId?: string }) =>
    value.targetId
        ? ` of ${format.userMention(value.targetId)}`
        : value.channelId
          ? ` in ${format.channelMention(value.channelId)}`
          : ""
function observed(value: ProviderObservation, action: ModerationCase["action"]) {
    // A jail is a change of roles, so whether the member is timed out says nothing about it
    const jailCase = action === "jail" || action === "unjail"
    const facts = [
        ...(value.memberPresent === undefined ? [] : [value.memberPresent ? "in the server" : "not in the server"]),
        ...(value.banned === undefined ? [] : [value.banned ? "banned" : "not banned"]),
        ...(value.timeoutUntil === undefined || jailCase
            ? []
            : [
                  value.timeoutUntil === null
                      ? "not timed out"
                      : `timed out until ${at(Date.parse(value.timeoutUntil))}`,
              ]),
        ...(value.slowmodeSeconds === undefined
            ? []
            : [value.slowmodeSeconds ? `slowmode ${duration(value.slowmodeSeconds)}` : "no slowmode"]),
    ]
    return `${ago(value.observedAt)}${facts.length ? `: ${facts.join(", ")}` : ""}`
}
/** Who opened a case: A staff member, or the automod rule or security check that acted */
const caseBy = (value: ModerationCase) =>
    value.actorId
        ? format.userMention(value.actorId)
        : value.origin === "automod"
          ? `Automod${value.ruleName ? ` rule ${value.ruleName}` : ""}`
          : value.origin === "penalty"
            ? "Automatic, warning limit"
            : value.origin === "jail"
              ? "Automatic, jail length ended"
              : value.incident
                ? `Security, ${incidentNames[value.incident].toLowerCase()}`
                : "Security"
/** The message a case is about, as a link */
const caseMessageLink = (message: ModerationMessage, serverId: string) =>
    links.message({ id: message.messageId, channelId: message.channelId }, { id: message.channelId, guildId: serverId })
/** A case with its reason and a few facts. Its staff log and member notice show only when they did not arrive, and edits are counted with the command that lists them */
function caseCard(value: ModerationCase, command: SafetyCommandText, serverId?: string): Card {
    const undelivered = (
        [
            ["staff log", value.logOutcome],
            ["member notice", value.notificationOutcome],
        ] as const
    ).flatMap(([name, outcome]) =>
        outcome === "none" || outcome === "sent" ? [] : [`${name} ${deliveryWords[outcome]}`],
    )
    const edits = value.erased ? 0 : value.correctionCount
    return {
        title: `Case #${value.caseNo}: ${actionNames[value.action]}`,
        description: value.erased ? "The reason was erased" : reasonText(value.reason),
        fields: [
            ["Result", `${caseResult(value, command)}${value.voided ? ", voided" : ""}`],
            ...field(value.targetId, "Member", () => format.userMention(value.targetId!)),
            ...field(value.channelId, "Channel", () => format.channelMention(value.channelId!)),
            ["By", `${caseBy(value)}${value.viaRight ? `, through the ${value.viaRight} bot-only right` : ""}`],
            ["When", ago(value.createdAt)],
            ...field(value.caught, "Messages caught", () => String(value.caught)),
            ...field(value.linkedCaseNo, "Linked case", () => `Case #${value.linkedCaseNo}`),
            ...field(value.message && serverId, "Message", () => caseMessageLink(value.message!, serverId!)),
            ...field(undelivered.length, "Not delivered", () =>
                undelivered.join(", ").replace(/^./, (letter) => letter.toUpperCase()),
            ),
            ...field(value.observation, "Last checked", () => observed(value.observation!, value.action)),
        ],
        ...(edits
            ? {
                  note: `Edited ${edits === 1 ? "once" : `${edits} times`}. ${code(command("mod", `history ${value.caseNo}`))}`,
              }
            : {}),
    }
}
/** One page of a case's edits, oldest first */
function caseHistoryCard(value: Extract<ModerationQueryResult, { type: "case-history" }>): Card {
    const line = (c: ModerationCorrection) =>
        c.type === "void"
            ? `Voided by ${format.userMention(c.actorId)} ${ago(c.createdAt)}`
            : `Reason changed by ${format.userMention(c.actorId)} ${ago(c.createdAt)}: ${reasonText(c.previousReason)} → ${reasonText(c.reason)}`
    return {
        title: `Case #${value.caseNo} history`,
        description:
            value.corrections.map(line).join("\n") ||
            (value.erased ? "The case's text was erased, with its edits" : "This case was never edited"),
    }
}
const caseLine = (value: ModerationCase) =>
    `**#${value.caseNo}** ${actionNames[value.action]}${subject(value)} by ${value.actorId ? format.userMention(value.actorId) : value.origin === "automod" ? "Automod" : value.origin === "penalty" || value.origin === "jail" ? "Automatic" : "Security"}, ${outcomeWords[value.outcome]}${value.voided ? ", voided" : ""}, ${ago(value.createdAt)}`

const ruleTypeNames: Record<AutomodRuleType, string> = {
    spam: "Spam",
    repeat: "Repeated messages",
    mentions: "Mentions in one message",
    "mention-rate": "Mention rate",
    "link-rate": "Link rate",
    words: "Words",
    domains: "Links to domains",
    invites: "Invites",
    "deceptive-links": "Deceptive links",
    "channel-burst": "Channel burst",
    attachments: "Attachments",
    "raid-wave": "Raid wave",
}
const ruleActionNames: Record<AutomodAction, string> = {
    log: "Log only",
    delete: "Delete the message",
    warn: "Warn",
    timeout: "Delete the message and time out",
}
/** The count a rule acts at, as a sentence. Rules that match content have none */
function ruleLimit(rule: AutomodRule) {
    const within = ` in ${duration(rule.windowSeconds)}`
    return rule.type === "spam"
        ? `${plural(rule.threshold, "message")}${within}`
        : rule.type === "repeat"
          ? `${plural(rule.threshold, "identical message")}${within}`
          : rule.type === "mention-rate"
            ? `${plural(rule.threshold, "mention")}${within}`
            : rule.type === "link-rate"
              ? `${plural(rule.threshold, "link")}${within}`
              : rule.type === "mentions"
                ? `${plural(rule.threshold, "mention")} in one message`
                : rule.type === "channel-burst"
                  ? `${plural(rule.threshold, "channel")}${within}`
                  : rule.type === "raid-wave"
                    ? `${plural(rule.threshold, "account")} posting the same content${within}`
                    : undefined
}
/** How many patterns a reply lists. One reply must fit Fluxer's message length, and the dashboard lists them all */
const SHOWN_PATTERNS = 20
/** A rule's patterns, the first 20 and then how many more */
const patternList = (patterns: readonly string[]) =>
    `${patterns.slice(0, SHOWN_PATTERNS).map(code).join(", ")}${patterns.length > SHOWN_PATTERNS ? ` and ${patterns.length - SHOWN_PATTERNS} more` : ""}`
/** What a rule matches: The count it acts at, or the content it looks for */
function ruleTrigger(rule: AutomodRule) {
    const limit = ruleLimit(rule),
        patterns = patternList(rule.patterns)
    if (limit) return `at ${limit}`
    if (rule.type === "domains")
        return rule.domainMode === "block"
            ? `when a message links to ${patterns || "a listed domain"}`
            : `when a message links to a domain other than ${patterns || "the listed ones"}`
    if (rule.type === "attachments")
        return rule.domainMode === "block"
            ? patterns
                ? `when a message attaches a dangerous file type or ${patterns}`
                : "when a message attaches a dangerous file type"
            : `when a message attaches a file other than ${patterns || "the listed extensions"}`
    if (rule.type === "deceptive-links")
        return `when a link imitates a well-known site${patterns ? ` or ${patterns}` : ""}`
    return `when a message contains ${patterns || "a listed pattern"}`
}
const ruleVerbs: Record<AutomodAction, string> = {
    log: "Logs the message",
    delete: "Deletes the message",
    warn: "Warns the member",
    timeout: "Deletes the message and times the member out",
}
/** A rule in one sentence. Exemptions and a priority other than 0 show only when set */
function ruleCard(rule: AutomodRule): Card {
    const skips = [
        ...(rule.exemptChannelIds.length ? [mentions(rule.exemptChannelIds, format.channelMention, "")] : []),
        ...(rule.exemptRoleIds.length ? [`members with ${mentions(rule.exemptRoleIds, format.roleMention, "")}`] : []),
    ]
    return {
        title: `Automod rule ${rule.name}`,
        description:
            `${ruleTypeNames[rule.type]} rule, ${onOff(rule.enabled).toLowerCase()}: ${ruleVerbs[rule.action]}${rule.action === "timeout" ? ` for ${duration(rule.durationSeconds)}` : ""} ` +
            `${ruleTrigger(rule)}, in ${mentions(rule.channelIds, format.channelMention, "every channel")}${skips.length ? `, skipping ${skips.join(" and ")}` : ""}${rule.priority ? `. Priority ${rule.priority}` : ""}`,
    }
}
/** The one rule setting an update changed, with its new value in the words of the rule card */
function ruleChange(patch: AutomodRulePatch, rule: AutomodRule) {
    const name = `Automod rule ${rule.name}`,
        limit = ruleLimit(rule)
    if (patch.enabled !== undefined) return `${name} is now ${onOff(rule.enabled).toLowerCase()}`
    if (patch.patterns || patch.addPatterns || patch.removePatterns)
        return rule.patterns.length > SHOWN_PATTERNS
            ? `${name} now has ${rule.patterns.length} patterns`
            : rule.patterns.length
              ? `${name} now matches ${patternList(rule.patterns)}`
              : `${name} has no patterns now`
    if (patch.channelIds)
        return `${name} now checks ${mentions(rule.channelIds, format.channelMention, "every channel")}`
    if (patch.exemptChannelIds)
        return rule.exemptChannelIds.length
            ? `${name} now skips ${mentions(rule.exemptChannelIds, format.channelMention, "")}`
            : `${name} skips no channels now`
    if (patch.exemptRoleIds)
        return rule.exemptRoleIds.length
            ? `${name} now skips members with ${mentions(rule.exemptRoleIds, format.roleMention, "")}`
            : `${name} skips no roles now`
    if (patch.durationSeconds && !patch.action)
        return `${name} now times out for ${duration(rule.durationSeconds)}${rule.action === "timeout" ? "" : ", once its action is a timeout"}`
    if (patch.action || patch.durationSeconds)
        return `${name} now acts with ${rule.action === "timeout" ? `a timeout of ${duration(rule.durationSeconds)}` : ruleActionNames[rule.action].toLowerCase()}`
    if (patch.domainMode)
        return rule.type === "attachments"
            ? `${name} now ${rule.domainMode === "block" ? "blocks dangerous and listed file extensions" : "allows only the listed file extensions"}`
            : `${name} now ${rule.domainMode === "block" ? "flags the listed domains" : "flags every domain not listed"}`
    if (patch.priority !== undefined) return `${name} now has priority ${rule.priority}`
    return limit ? `${name} now acts at ${limit}` : `${name} updated`
}
const recoveryTypes: Record<SecurityRecovery["type"], string> = { timeout: "Timeout", lock: "Lock", ban: "Ban" }
const recoveryLine = (value: SecurityRecovery, command: SafetyCommandText) =>
    `**Case #${value.caseNo}** ${recoveryTypes[value.type]}${subject(value)}: ${
        value.status === "pending"
            ? "Starting"
            : value.status === "active"
              ? "Active"
              : `Not confirmed yet. Run ${code(command("security", `recover ${value.caseNo}`))}`
    }${value.knownDeadline ? `, ends ${at(value.knownDeadline)}` : ""}`

/** One feature's settings. A status command shows only the feature it names */
export function settingsCard(
    s: ModerationSettings,
    view: SettingsView,
    command: SafetyCommandText,
    openAppeals?: { count: number; more: boolean },
): Card {
    const honeypots = s.honeypotEnabled
        ? s.securityEnabled
            ? "On"
            : `On, but security is off. Turn it on with ${code(command("security", "module on"))}`
        : "Off"
    const appeals = s.appealsEnabled ? (s.defcon === 1 ? "On, but paused while DEFCON is 1" : "On") : "Off"
    const joins = `${plural(s.joinThreshold, "join")} in ${duration(s.joinWindowSeconds)}`
    switch (view) {
        case "mod":
            return {
                title: "Moderation",
                fields: [
                    ["Status", onOff(s.manualModerationEnabled)],
                    ...Object.entries(s.staffRoleIds).map(([kind, ids]): Field => [
                        staffNames[kind as StaffClass],
                        staff(ids),
                    ]),
                    ["Warning limit", warningLimitText(s)],
                    ["Cases kept", s.caseRetentionDays ? `For ${plural(s.caseRetentionDays, "day")}` : "Until erased"],
                ],
            }
        case "logs":
            return {
                title: "Moderation log",
                fields: [
                    [
                        "Log channel",
                        s.logChannelId
                            ? format.channelMention(s.logChannelId)
                            : `Not set. Run ${code(command("logs", "channel #channel"))}`,
                    ],
                    ["Case readers", staff(s.staffRoleIds.cases)],
                ],
            }
        case "automod":
            return {
                title: "Automod",
                fields: [
                    ["Status", onOff(s.automodEnabled)],
                    ["Mode", mode(s.automodMode)],
                    ["Bot and webhook messages", s.automodBotMessagesEnabled ? "Checked" : "Not checked"],
                    ["Automod staff", staff(s.staffRoleIds.automod)],
                    ["Rules", code(command("automod", "list"))],
                ],
            }
        case "security": {
            const alt = altGuardSettings(s),
                probation = probationSettings(s)
            const altParts = [
                ...(alt.altMinAccountAgeHours > 0 ? [`age under ${alt.altMinAccountAgeHours}h`] : []),
                ...(alt.altRequireAvatar ? ["default avatar"] : []),
                ...(alt.altFlagSpammer ? ["spammer flag"] : []),
                ...(alt.altBanEvaderNames ? ["ban evaders"] : []),
                ...(alt.altSuspiciousNames ? ["suspicious handles"] : []),
            ]
            const altActionText =
                alt.altAction === "quarantine"
                    ? `quarantine ${duration(alt.altQuarantineSeconds)}`
                    : alt.altAction === "jail"
                      ? `jail ${duration(alt.altQuarantineSeconds)}`
                      : "log"
            const probationBlocks = [
                ...(probation.probationBlockLinks ? ["links"] : []),
                ...(probation.probationBlockInvites ? ["invites"] : []),
                ...(probation.probationBlockAttachments ? ["attachments"] : []),
                ...(probation.probationBlockForwards ? ["forwards"] : []),
            ]
            const probationActionText =
                probation.probationAction === "timeout"
                    ? `timeout ${duration(probation.probationDurationSeconds)}`
                    : probation.probationAction
            const joinExtras = [
                ...(s.joinDefcon2 ? ["sets DEFCON 2"] : []),
                ...(alt.joinPauseInvites ? ["pauses invites"] : []),
            ]
            return {
                title: "Security",
                description: [
                    s.securityEnabled ? `On, ${mode(s.securityMode).toLowerCase()}` : "Off",
                    `Join protection ${s.joinEnabled ? `on at ${joins}${joinExtras.length ? `, and a join burst ${joinExtras.join(" and ")}` : ""}` : "off"}`,
                    `Alt guard ${alt.altGuardEnabled ? `on (${altActionText}${altParts.length ? `, checks ${altParts.join(", ")}` : ""})` : "off"}`,
                    `New-member probation ${probation.probationEnabled ? `on for ${plural(probation.probationMinutes, "minute")} (${probationActionText}${probationBlocks.length ? `, blocks ${probationBlocks.join(", ")}` : ""})` : "off"}`,
                    `Honeypots ${s.honeypotEnabled ? `on in ${mentions(s.honeypotChannelIds, format.channelMention, "no channels yet")}` : "off"}, watchlist ${onOff(s.watchlistEnabled).toLowerCase()}`,
                    ...(s.staffRoleIds.security.length ? [`Security staff: ${staff(s.staffRoleIds.security)}`] : []),
                ].join("\n"),
            }
        }
        case "honeypots":
            return {
                title: "Honeypots",
                fields: [
                    ["Status", honeypots],
                    ["Channels", mentions(s.honeypotChannelIds, format.channelMention, "None")],
                ],
            }
        case "defcon":
            return {
                title: "DEFCON",
                fields: [["Level", `${s.defcon}: ${defconMeaning[s.defcon]}`]],
                note: `DEFCON limits who can use NeonFlux and locks no channel. ${code(command("lockdown", "on"))} stops members from posting`,
            }
        case "diagnose":
            return {
                title: "DEFCON check",
                fields: [
                    ["Level", `${s.defcon}: ${defconMeaning[s.defcon]}`],
                    ["Manual moderation", onOff(s.manualModerationEnabled)],
                    ["Automod", `${onOff(s.automodEnabled)}, ${mode(s.automodMode).toLowerCase()}`],
                    ["Security", `${onOff(s.securityEnabled)}, ${mode(s.securityMode).toLowerCase()}`],
                    [
                        "Join protection",
                        s.joinEnabled ? `On at ${joins}${s.joinDefcon2 ? ". A join burst sets DEFCON 2" : ""}` : "Off",
                    ],
                    ["Honeypots", honeypots],
                    ["Appeals", appeals],
                ],
            }
        case "appeal":
            return {
                title: "Appeals",
                fields: [
                    ["Status", appeals],
                    ["Reviewers", staff(s.staffRoleIds.appeals)],
                    [
                        "Waiting for review",
                        `${openAppeals === undefined ? "" : `${openAppeals.more ? "More than 1000" : openAppeals.count}. `}Run ${code(command("appeal", "review"))} for the list, sent by DM${openAppeals && (openAppeals.count > 0 || openAppeals.more) ? `. List them with ${code(command("appeal", "review open"))}` : ""}`,
                    ],
                ],
            }
    }
}
/** What the warning limit does now */
function warningLimitText(s: ModerationSettings) {
    const limit = warningLimit(s)
    if (!limit.warningPenaltyEnabled) return "Off"
    const rule = `A timeout of ${duration(limit.warningPenaltySeconds)} after ${plural(limit.warningPenaltyCount, "warning")} in ${plural(limit.warningPenaltyDays, "day")}`
    return s.automodMode === "enforce" ? rule : `${rule}. Automod is on watch only, so this only writes it down`
}
/** A settings change in one sentence per changed setting */
export function settingsChange(
    patch: Extract<ModerationManageOperation, { type: "settings" }>["patch"],
    s: ModerationSettings,
) {
    const now = (value: boolean) => `now ${onOff(value).toLowerCase()}`
    const alt = altGuardSettings(s),
        probation = probationSettings(s)
    return Object.keys(patch)
        .map((key) => {
            switch (key as keyof typeof patch) {
                case "warningPenaltyEnabled":
                case "warningPenaltyCount":
                case "warningPenaltyDays":
                case "warningPenaltySeconds":
                    return `Warning limit: ${warningLimitText(s)}`
                // !report answers its own settings, and this serves a change made any other way
                case "reportChannelId":
                case "reportHourlyLimit":
                    return s.reportChannelId
                        ? `Reports go to ${format.channelMention(s.reportChannelId)}, up to ${plural(reportSettings(s).reportHourlyLimit, "report")} per member and hour`
                        : "Reports are off"
                case "manualModerationEnabled":
                    return `Manual moderation is ${now(s.manualModerationEnabled)}`
                case "staffRoleIds":
                    return Object.keys(patch.staffRoleIds!)
                        .map(
                            (kind) =>
                                `${staffNames[kind as StaffClass]} are now ${s.staffRoleIds[kind as StaffClass].map(format.roleMention).join(", ") || "only the owner and Administrators"}`,
                        )
                        .join("\n")
                case "logChannelId":
                    return s.logChannelId
                        ? `Moderation logs now go to ${format.channelMention(s.logChannelId)}`
                        : "Moderation logs are off"
                case "automodEnabled":
                    return `Automod is ${now(s.automodEnabled)}`
                case "automodMode":
                    return s.automodMode === "enforce"
                        ? "Automod now acts on its rules"
                        : "Automod is now on watch only, so it writes down what its rules catch and touches nobody"
                case "automodBotMessagesEnabled":
                    return `Automod ${s.automodBotMessagesEnabled ? "now checks" : "no longer checks"} bot and webhook messages`
                case "securityEnabled":
                    return `Security is ${now(s.securityEnabled)}`
                case "securityMode":
                    return s.securityMode === "enforce"
                        ? "Security now acts on what it finds"
                        : "Security is now on watch only, so it writes down what it finds and touches nobody"
                case "joinEnabled":
                    return `Join protection is ${now(s.joinEnabled)}`
                case "joinThreshold":
                case "joinWindowSeconds":
                    return `Join protection now acts at ${plural(s.joinThreshold, "join")} in ${duration(s.joinWindowSeconds)}`
                case "joinDefcon2":
                    return s.joinDefcon2 ? "A join burst now sets DEFCON 2" : "A join burst no longer changes DEFCON"
                case "joinPauseInvites":
                    return alt.joinPauseInvites
                        ? "An enforced join burst now pauses server invites"
                        : "A join burst no longer pauses server invites"
                case "altGuardEnabled":
                    return `Alt guard is ${now(alt.altGuardEnabled)}`
                case "altMinAccountAgeHours":
                    return alt.altMinAccountAgeHours > 0
                        ? `Alt guard now flags accounts younger than ${plural(alt.altMinAccountAgeHours, "hour")}`
                        : "Alt guard no longer checks account age"
                case "altRequireAvatar":
                    return alt.altRequireAvatar
                        ? "Alt guard now flags accounts with a default avatar"
                        : "Alt guard no longer flags default avatars"
                case "altFlagSpammer":
                    return alt.altFlagSpammer
                        ? "Alt guard now flags accounts marked as spammer by Fluxer"
                        : "Alt guard no longer checks the Fluxer spammer flag"
                case "altBanEvaderNames":
                    return alt.altBanEvaderNames
                        ? "Alt guard now checks names against recently banned or jailed accounts"
                        : "Alt guard no longer checks recently banned or jailed names"
                case "altSuspiciousNames":
                    return alt.altSuspiciousNames
                        ? "Alt guard now checks for spoofed and throwaway handles"
                        : "Alt guard no longer checks handle patterns"
                case "altAction":
                    return `Alt guard action is now ${alt.altAction === "log" ? "log" : `${alt.altAction} for ${duration(alt.altQuarantineSeconds)}`}`
                case "altQuarantineSeconds":
                    return `Alt guard ${alt.altAction === "jail" ? "jail" : "quarantine"} duration is now ${duration(alt.altQuarantineSeconds)}`
                case "probationEnabled":
                    return `New-member probation is ${now(probation.probationEnabled)}`
                case "probationMinutes":
                    return `New-member probation window is now ${plural(probation.probationMinutes, "minute")}`
                case "probationBlockLinks":
                    return `New-member probation ${probation.probationBlockLinks ? "now blocks" : "no longer blocks"} links`
                case "probationBlockInvites":
                    return `New-member probation ${probation.probationBlockInvites ? "now blocks" : "no longer blocks"} invites`
                case "probationBlockAttachments":
                    return `New-member probation ${probation.probationBlockAttachments ? "now blocks" : "no longer blocks"} attachments`
                case "probationBlockForwards":
                    return `New-member probation ${probation.probationBlockForwards ? "now blocks" : "no longer blocks"} forwarded messages`
                case "probationAction":
                    return `New-member probation action is now ${probation.probationAction === "timeout" ? `timeout for ${duration(probation.probationDurationSeconds)}` : probation.probationAction}`
                case "probationDurationSeconds":
                    return `New-member probation timeout duration is now ${duration(probation.probationDurationSeconds)}`
                case "probationExemptRoleIds":
                    return probation.probationExemptRoleIds.length
                        ? `New-member probation now skips ${mentions(probation.probationExemptRoleIds, format.roleMention, "")}`
                        : "New-member probation skips no roles now"
                case "honeypotEnabled":
                    return `Honeypots are ${now(s.honeypotEnabled)}`
                case "honeypotChannelIds":
                    return `Honeypot channels: ${mentions(s.honeypotChannelIds, format.channelMention, "none")}`
                case "watchlistEnabled":
                    return `The watchlist is ${now(s.watchlistEnabled)}`
                case "appealsEnabled":
                    return `Appeals are ${now(s.appealsEnabled)}`
                case "defcon":
                    return `DEFCON is now ${s.defcon}: ${defconMeaning[s.defcon]}${s.defcon === 3 ? "" : ". It locks no channel, so members can still post. Stop that with `!lockdown on`"}`
                case "caseRetentionDays":
                    return s.caseRetentionDays
                        ? `Cases are now kept for ${plural(s.caseRetentionDays, "day")}`
                        : "Cases are now kept until erased"
            }
        })
        .filter((line, index, lines) => lines.indexOf(line) === index)
        .join("\n")
}

/** A query result as a card. Lists name the command that shows one entry */
export function queryCard(
    result: ModerationQueryResult,
    view: SettingsView,
    command: SafetyCommandText,
    serverId?: string,
): Card {
    switch (result.type) {
        case "settings":
            return settingsCard(
                result.settings,
                view,
                command,
                result.openAppeals === undefined
                    ? undefined
                    : { count: result.openAppeals, more: result.moreOpenAppeals === true },
            )
        // Only the bot reads this one, before an unjail
        case "jail-record":
            return { title: "Jail", description: `${result.roleIds.length} roles stored` }
        case "case":
            return caseCard(result.case, command, serverId)
        case "case-history":
            return caseHistoryCard(result)
        case "cases":
            return {
                title: "Cases",
                description: result.cases.map(caseLine).join("\n") || "No cases yet",
                fields: result.cases.length
                    ? [["Details", code(command(view === "logs" ? "logs" : "mod", "show <case>"))]]
                    : [],
            }
        case "rule":
            return ruleCard(result.rule)
        case "rules":
            return {
                title: "Automod rules",
                description:
                    result.rules
                        .map(
                            (rule) =>
                                `**${rule.name}** ${ruleTypeNames[rule.type]}, ${ruleActionNames[rule.action].toLowerCase()}, ${onOff(rule.enabled).toLowerCase()}`,
                        )
                        .join("\n") || "No automod rules yet",
                fields: result.rules.length ? [["Details", code(command("automod", "show <name>"))]] : [],
            }
        case "watchlist":
            return {
                title: "Watchlist",
                description:
                    result.entries
                        .map(
                            (entry) =>
                                `${format.userMention(entry.userId)}: ${clip(entry.reason, 80)}, added ${ago(entry.createdAt)}`,
                        )
                        .join("\n") || "No watchlist entries yet",
                fields: result.entries.length ? [["Details", code(command("security", "watchlist show @user"))]] : [],
            }
        case "watchlist-entry":
            return {
                title: "Watchlist entry",
                description: result.entry.reason,
                fields: [
                    ["Member", format.userMention(result.entry.userId)],
                    ["Added", ago(result.entry.createdAt)],
                ],
            }
        case "recoveries":
            return {
                title: "Security recoveries",
                description:
                    result.recoveries.map((value) => recoveryLine(value, command)).join("\n") || "No open recoveries",
            }
        case "recovery":
            return { title: "Security recovery", description: recoveryLine(result.recovery, command) }
    }
}
export function manageConfirmation(
    result: Exclude<ModerationManageResult, { duplicate: true }>,
    operation: ModerationManageOperation,
) {
    switch (result.type) {
        case "settings":
            return operation.type === "settings" ? settingsChange(operation.patch, result.settings) : "Settings saved"
        case "case":
            return `Reason for case #${result.case.caseNo} updated`
        case "rule":
            return operation.type === "rule-update"
                ? ruleChange(operation.patch, result.rule)
                : `Automod rule ${result.rule.name} created`
        case "deleted":
            return `Automod rule ${result.name} deleted`
        case "watchlist":
            return `${format.userMention(result.entry.userId)} is on the watchlist`
        case "watchlist-removed":
            return `${format.userMention(result.userId)} is no longer on the watchlist`
        case "erased":
            return `Erased the text of ${plural(result.cases, "case")} and ${plural(result.appeals, "appeal")}. The case records and any active recovery stay`
        case "private-role":
            return result.roleId
                ? `Private data role: ${format.roleMention(result.roleId)}. Members with it and the server owner can view private cases on the website`
                : "Private data role cleared. Only the server owner can view private cases on the website"
        case "right-refused":
            return result.reason === "limit"
                ? `You went over the ${result.right} limit, so nothing was done and your bot-only rights are suspended until the server owner clears them`
                : `Staff together reached the server's ceiling for ${result.right}, so nothing was done. Try again later`
    }
}

const appealStatus: Record<Appeal["status"], string> = {
    open: "Waiting for review",
    accepted: "Accepted",
    rejected: "Rejected",
    withdrawn: "Withdrawn",
}
/** The command that undoes what an appealed case did, or undefined for one that leaves nothing to undo, such as a kick */
function undoCommand(value: Appeal, action: ModerationActionType, command: SafetyCommandText) {
    const linked = `${value.userId} case ${value.caseNo}`
    switch (action) {
        case "ban":
            return command("mod", `unban ${linked}`)
        case "timeout":
            return command("mod", `untimeout ${linked}`)
        case "quarantine":
            return command("security", `release ${linked}`)
        case "jail":
            return command("mod", `unjail ${linked}`)
        case "warn":
            return command("mod", `void ${value.caseNo}`)
        default:
            return undefined
    }
}
/** What staff read about a new appeal in their log channel. Its text stays private until a reviewer opens it */
export const newAppealCard = (value: Appeal, command: SafetyCommandText): Card => ({
    title: `New appeal #${value.appealNo}`,
    fields: [
        ["Member", format.userMention(value.userId)],
        ["Case", code(command("mod", `show ${value.caseNo}`))],
        ["Read and decide it", code(command("appeal", `review ${value.appealNo}`))],
    ],
})
/** An appeal. Staff also see whose appeal it is, and the command that undoes its case once it was approved */
export function appealCard(
    value: Appeal,
    staffView: boolean,
    command: SafetyCommandText,
    caseAction?: ModerationActionType,
): Card {
    const approved = staffView && value.status === "accepted",
        undo = approved && caseAction ? undoCommand(value, caseAction, command) : undefined
    return {
        title: `Appeal #${value.appealNo}`,
        description: value.erased ? "The appeal text was erased" : value.text,
        fields: [
            ["Status", appealStatus[value.status]],
            ...field(staffView, "Member", () => format.userMention(value.userId)),
            ["Case", `Case #${value.caseNo}`],
            ...field(!value.erased && value.decisionReason, "Decision", () => value.decisionReason!),
            ["Sent", ago(value.createdAt)],
            ...field(value.decidedAt !== undefined, value.status === "withdrawn" ? "Withdrawn" : "Decided", () =>
                ago(value.decidedAt!),
            ),
            ...field(undo, "Undo it with", () => code(undo!)),
        ],
        footer: !approved
            ? "A decision does not undo the action. Staff reverse it separately"
            : undo
              ? "Approving does not undo the action"
              : `The case leaves nothing to undo. Look at it with ${command("mod", `show ${value.caseNo}`)}`,
    }
}
export function appealListCard(
    appeals: readonly Appeal[],
    staffView: boolean,
    command: SafetyCommandText,
    waiting = false,
): Card {
    return {
        title: waiting ? "Appeals waiting" : staffView ? "Appeals" : "Your appeals",
        description:
            appeals
                .map(
                    (value) =>
                        `**#${value.appealNo}** Case #${value.caseNo}${staffView ? ` by ${format.userMention(value.userId)}` : ""}, ${appealStatus[value.status].toLowerCase()}, sent ${ago(value.createdAt)}${value.erased ? "" : `: ${clip(value.text, 80)}`}`,
                )
                .join("\n") || (waiting ? "No appeals wait for review" : "No appeals yet"),
        fields: appeals.length
            ? [["Details", code(command("appeal", staffView ? "review <appeal>" : "show <appeal>"))]]
            : [],
    }
}
// A page can end on a long run of cases that cannot be appealed while older ones remain
export function appealCasesCard(cases: readonly AppealCaseSummary[], command: SafetyCommandText, more: boolean): Card {
    return {
        title: "Cases you can appeal",
        description:
            cases
                .map(
                    (value) =>
                        `**Case #${value.caseNo}** ${actionNames[value.action]}, ${ago(value.createdAt)}: ${clip(reasonText(value.reason), 80)}`,
                )
                .join("\n") || (more ? "No appealable cases on this page" : "You have no cases to appeal"),
        fields: cases.length ? [["Appeal", code(command("appeal", "submit <case> <your reason>"))]] : [],
    }
}
