import { OwnerNote, plainName, wordsOf } from "./form-parts"
import { useState } from "react"
import type { ReactNode } from "react"
import { SERVER_ROLES, STRUCTURE_CHANNELS } from "@neonflux/contracts/common"
import { altGuardSettings, isWebsiteName, probationSettings, warningLimit } from "@neonflux/contracts/moderation"
import type {
    AltGuardAction,
    AutomodRule,
    ModerationSettings,
    ProbationAction,
    StaffClass,
} from "@neonflux/contracts/moderation"
import {
    isValidAttachmentExtension,
    matchesAttachmentRule,
    normalizeAttachmentExtension,
} from "@neonflux/contracts/security-guards"
import { messageChannels, selectableRoles } from "./catalog-options"
import { ConfigForm, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, MemberField, NameField, NumberField, StringList } from "./configuration-fields"
import { idValue, idsValue, nameValue, numberValue, stringsValue } from "./configuration-values"
import { FilterScene, NoticeScene, useDrafted } from "./member-view"
import { NewItem } from "./page-parts"
import {
    Check,
    Choices,
    DurationField,
    Guard,
    Guards,
    LeftPages,
    lengthWords,
    spell,
    switchField,
} from "./protect-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FieldWords, FormValues } from "./settings-form"

type Edit = (key: string, value: string | boolean) => void
type Patch = Partial<ModerationSettings>

const staffScopes: StaffClass[] = ["moderation", "cases", "automod", "security", "appeals"]
const staffJobs: Record<StaffClass, string> = {
    moderation: "Warn, kick, ban and time out",
    cases: "Read cases",
    automod: "Look at the filters",
    security: "Lock channels and the server",
    appeals: "Decide appeals",
}
const listOf = (value: FormValues[string] | undefined) => JSON.parse(String(value)) as string[]
/** Only the settings that differ from base, so an untouched change made elsewhere is never reverted or sent as a staff change */
function changedSettings(patch: Patch, base: Patch, allowed: ReadonlySet<string>): Patch {
    // Stored settings may list the staff scopes in another order, which is not a change
    const canonical = (value: unknown) =>
        JSON.stringify(value, (_, nested) =>
            nested && typeof nested === "object" && !Array.isArray(nested)
                ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)))
                : nested,
        )
    const changed = Object.fromEntries(
        Object.entries(patch).filter(
            ([key, value]) => allowed.has(key) && canonical(value) !== canonical(base[key as keyof ModerationSettings]),
        ),
    )
    if (!Object.keys(changed).length) throw new FormInputError("These values match the current settings")
    return changed
}
const pickBase = (base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.keys(patch).map((key) => [key, base[key]]))
/** The settings behind the fields a person edited. The staff roles are one setting, and keeping cases is one with two fields */
const editedSettings = (dirtyKeys: ReadonlySet<string>) =>
    new Set(
        Array.from(dirtyKeys, (key) =>
            key.startsWith("staff:") ? "staffRoleIds" : key === "keepCases" ? "caseRetentionDays" : key,
        ),
    )

const parseFlag =
    (key: keyof ModerationSettings) =>
    (values: FormValues): Patch => ({ [key]: Boolean(values[key]) })
const parseStaff = (values: FormValues): Patch => ({
    staffRoleIds: Object.fromEntries(
        staffScopes.map((scope) => [scope, idsValue(values[`staff:${scope}`], SERVER_ROLES, "staff roles")]),
    ) as ModerationSettings["staffRoleIds"],
})
const parseKeep = (values: FormValues): Patch => ({
    caseRetentionDays:
        values.keepCases === "days" ? numberValue(values.caseRetentionDays, 1, 3650, "days to keep cases") : null,
})
const parseWarnings = (values: FormValues): Patch => ({
    warningPenaltyCount: numberValue(values.warningPenaltyCount, 2, 20, "warnings before a time-out"),
    warningPenaltyDays: numberValue(values.warningPenaltyDays, 1, 365, "days a warning counts"),
    warningPenaltySeconds: numberValue(values.warningPenaltySeconds, 1, 31536000, "seconds of time-out"),
})
const parseJoins = (values: FormValues): Patch => ({
    joinThreshold: numberValue(values.joinThreshold, 2, 100, "people"),
    joinWindowSeconds: numberValue(values.joinWindowSeconds, 1, 300, "seconds"),
    joinDefcon2: Boolean(values.joinDefcon2),
    joinPauseInvites: Boolean(values.joinPauseInvites),
})
const parseTraps = (values: FormValues): Patch => ({
    honeypotChannelIds: idsValue(values.honeypotChannelIds, STRUCTURE_CHANNELS, "trap channels"),
})
const parseAccounts = (values: FormValues): Patch => ({
    altMinAccountAgeHours: numberValue(values.altMinAccountAgeHours, 0, 8760, "hours of account age"),
    altRequireAvatar: Boolean(values.altRequireAvatar),
    altFlagSpammer: Boolean(values.altFlagSpammer),
    altBanEvaderNames: Boolean(values.altBanEvaderNames),
    altSuspiciousNames: Boolean(values.altSuspiciousNames),
    altAction: values.altAction as AltGuardAction,
    altQuarantineSeconds: numberValue(values.altQuarantineSeconds, 60, 604800, "seconds to hold an account"),
})
const parseProbation = (values: FormValues): Patch => ({
    probationMinutes: numberValue(values.probationMinutes, 1, 10080, "minutes after joining"),
    probationBlockLinks: Boolean(values.probationBlockLinks),
    probationBlockInvites: Boolean(values.probationBlockInvites),
    probationBlockAttachments: Boolean(values.probationBlockAttachments),
    probationBlockForwards: Boolean(values.probationBlockForwards),
    probationAction: values.probationAction as ProbationAction,
    probationDurationSeconds: numberValue(values.probationDurationSeconds, 60, 86400, "seconds of time-out"),
    probationExemptRoleIds: idsValue(values.probationExemptRoleIds, SERVER_ROLES, "roles"),
})
const parseLevel = (values: FormValues): Patch => ({
    defcon: numberValue(values.defcon, 1, 3, "level") as 1 | 2 | 3,
})

/** Filters and join checks are off, write down what they would do, or act. The words are the values, so the save bar reads well */
type Power = "Off" | "Watch only" | "Act"
const powerOf = (enabled: boolean, mode: ModerationSettings["automodMode"]): Power =>
    !enabled ? "Off" : mode === "enforce" ? "Act" : "Watch only"
const powers: ReadonlyArray<{ value: Power; label: string }> = [
    { value: "Off", label: "Off" },
    { value: "Watch only", label: "Watch only" },
    { value: "Act", label: "Act" },
]
/** What a choice changes of one module. Switching off sends the switch alone, which level 1 still allows */
function powerPatch(kind: "automod" | "security", power: Power, settings: ModerationSettings): Patch {
    const next: Patch = {
        [`${kind}Enabled`]: power !== "Off",
        ...(power === "Off" ? {} : { [`${kind}Mode`]: power === "Act" ? "enforce" : "dry-run" }),
    }
    return changedSettings(next, settings, new Set(Object.keys(next)))
}

const accountActions = [
        { value: "log", label: "Only write it down" },
        { value: "quarantine", label: "Time out" },
        { value: "jail", label: "Jail", about: "Needs the jail to be on" },
    ],
    newcomerActions = [
        { value: "log", label: "Only write it down" },
        { value: "delete", label: "Delete the message" },
        { value: "timeout", label: "Time out", about: "Deletes the message too" },
    ],
    keeping = [
        { value: "keep", label: "Until someone erases them" },
        { value: "days", label: "For a while" },
    ]
const levels = [
    { value: "3", label: "Normal", effect: "Everything works" },
    {
        value: "2",
        label: "Staff only",
        effect: "NeonFlux listens to staff only. Members can still appeal",
        tone: "warn",
    },
    {
        value: "1",
        label: "Emergency",
        effect: "Only the owner and Administrators control NeonFlux, and its posts pause",
        tone: "danger",
    },
] as const

/** What each filter catches. Its amounts are where most servers start */
const filters: Record<
    AutomodRule["type"],
    { label: string; start?: Partial<Pick<AutomodRule, "threshold" | "windowSeconds" | "patterns">> }
> = {
    // Five short messages in a row are ordinary chat
    spam: { label: "Too many messages", start: { threshold: 8, windowSeconds: 10 } },
    repeat: {
        label: "Repeated messages",
        start: { threshold: 3, windowSeconds: 30 },
    },
    "channel-burst": {
        label: "Many channels at once",
        start: { threshold: 4, windowSeconds: 15 },
    },
    "raid-wave": {
        label: "Many accounts, one message",
        start: { threshold: 4, windowSeconds: 20 },
    },
    mentions: {
        label: "Mentions in one message",
        start: { threshold: 5 },
    },
    "mention-rate": {
        label: "Mentions over time",
        start: { threshold: 10, windowSeconds: 30 },
    },
    "link-rate": {
        label: "Links over time",
        start: { threshold: 6, windowSeconds: 30 },
    },
    "deceptive-links": {
        label: "Fake links",
    },
    invites: {
        label: "Server invites",
        start: {
            patterns: ["fluxer.gg/", "fluxer.app/invite/", "fluxer.com/invite/", "discord.gg/", "discord.com/invite/"],
        },
    },
    domains: { label: "Websites" },
    words: { label: "Words" },
    attachments: {
        label: "Files",
    },
}
const counted: Partial<Record<AutomodRule["type"], string>> = {
    spam: "Messages",
    repeat: "Times",
    "channel-burst": "Channels",
    "raid-wave": "Accounts",
    mentions: "Mentions",
    "mention-rate": "Mentions",
    "link-rate": "Links",
}
const leastCount = (type: AutomodRule["type"]) => (type === "channel-burst" || type === "raid-wave" ? 2 : 1)
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const filterAction = (rule: Pick<AutomodRule, "action" | "durationSeconds">) =>
    ({
        log: "Only write it down",
        delete: "Delete the message",
        warn: "Warn the member",
        timeout: `Delete the message and time out for ${spell(rule.durationSeconds)}`,
    })[rule.action]

function ruleValues(rule?: AutomodRule): FormValues {
    return {
        name: rule?.name ?? "",
        type: rule?.type ?? "spam",
        priority: String(rule?.priority ?? 0),
        action: rule?.action ?? "delete",
        threshold: String(rule?.threshold ?? 5),
        windowSeconds: String(rule?.windowSeconds ?? 10),
        durationSeconds: String(rule?.durationSeconds ?? 600),
        patterns: JSON.stringify(rule?.patterns ?? []),
        domainMode: rule?.domainMode ?? "block",
        channelIds: JSON.stringify(rule?.channelIds ?? []),
        exemptChannelIds: JSON.stringify(rule?.exemptChannelIds ?? []),
        exemptRoleIds: JSON.stringify(rule?.exemptRoleIds ?? []),
    }
}
/** A website's plain name from what a person has at hand, which is most often a whole link. www. goes too, since a name covers what stands before it */
function websiteName(entry: string) {
    const typed = entry.trim().replace(/^(?:\*\.)+/, "")
    try {
        const { hostname } = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
        return hostname.replace(/^www\.(?=.+\.)/, "").replace(/\.$/, "")
    } catch {
        return typed
    }
}
function ruleValue(values: FormValues): Omit<AutomodRule, "enabled"> {
    const type = values.type as AutomodRule["type"]
    const domainMode = values.domainMode as AutomodRule["domainMode"]
    const rawPatterns = stringsValue(values.patterns, 1000, 200, "entries"),
        websites = type === "domains" || type === "deceptive-links"
    const patterns = websites ? [...new Set(rawPatterns.map(websiteName))] : rawPatterns
    if (!patterns.length && (type === "words" || type === "domains" || type === "invites"))
        throw new FormInputError(
            type === "words"
                ? "Write at least one word or phrase"
                : type === "domains"
                  ? "Write at least one website, such as example.org"
                  : "Write at least one start of an invite link, such as fluxer.gg/",
        )
    if (websites) {
        const wrong = rawPatterns.find((entry) => !isWebsiteName(websiteName(entry)))
        if (wrong) throw new FormInputError(`Write a website as example.org. This one does not fit: ${wrong}`)
    }
    if (type === "attachments") {
        if (domainMode === "allow" && rawPatterns.length === 0)
            throw new FormInputError("Add at least one file type that stays allowed")
        const invalid = rawPatterns.find((pattern) => !isValidAttachmentExtension(pattern))
        if (invalid)
            throw new FormInputError(`Write file types such as exe, bat or zip. This one does not fit: ${invalid}`)
    }
    return {
        name: nameValue(values.name || type, "filter name"),
        type,
        priority: numberValue(values.priority, -100, 100, "the order"),
        action: values.action as AutomodRule["action"],
        threshold: numberValue(values.threshold, leastCount(type), 100, "the count"),
        windowSeconds: numberValue(values.windowSeconds, 1, 300, "seconds"),
        durationSeconds: numberValue(values.durationSeconds, 1, 31536000, "seconds of time-out"),
        patterns: type === "attachments" ? rawPatterns.map(normalizeAttachmentExtension) : patterns,
        domainMode,
        channelIds: idsValue(values.channelIds, STRUCTURE_CHANNELS, "channels"),
        exemptChannelIds: idsValue(values.exemptChannelIds, STRUCTURE_CHANNELS, "channels"),
        exemptRoleIds: idsValue(values.exemptRoleIds, SERVER_ROLES, "roles"),
    }
}

export function SafetySettings(props: ConfigSectionProps<"moderation">) {
    const { remote, queue, connected } = props,
        { data, configRevision: revision, jobs } = remote,
        { settings, privateDataRoleId, rules, watchlist } = data
    // The server owner alone chooses who may view private cases, and the bot rechecks ownership before it applies the change
    const owner = props.catalog?.ownerId !== undefined && props.catalog.ownerId === props.userId
    const prefix = props.prefix ?? "!"
    const common = { queue, connected, jobs },
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        roles = selectableRoles(props.catalog),
        roleName = (id: string) => roles.find((role) => role.id === id)?.name ?? `Role ${id}`,
        channelName = (id: string) =>
            `#${props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `channel ${id}`}`
    const appeals = useDrafted<boolean>("Appeals", "appealsEnabled", settings.appealsEnabled)
    const limit = warningLimit(settings),
        accounts = altGuardSettings(settings),
        probation = probationSettings(settings)

    /** A form over some of the settings. It sends only what the person changed, and what those settings were when they started */
    const settingsForm = (form: {
        title: string
        values: FormValues
        parse: (values: FormValues) => Patch
        fields: (values: FormValues, edit: Edit, disabled: boolean) => ReactNode
        fieldLabels?: Record<string, string>
        fieldWords?: FieldWords | undefined
    }) => (
        <ConfigForm<"moderation">
            {...common}
            title={form.title}
            description=""
            {...(form.fieldLabels ? { fieldLabels: form.fieldLabels } : {})}
            fieldWords={form.fieldWords}
            snapshot={{
                revision,
                values: form.values,
                ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
            }}
            operation={(values, meta) => ({
                type: "settings",
                patch: changedSettings(form.parse(values), form.parse(meta.baseValues), editedSettings(meta.dirtyKeys)),
            })}
            expectedBase={(meta, op) =>
                op.type === "settings" ? pickBase(form.parse(meta.baseValues), op.patch) : undefined
            }
            fields={form.fields}
        />
    )
    /** The switch of one setting, which saves at once */
    const flag = (key: keyof ModerationSettings, title: string, value: boolean) =>
        settingsForm({ title, values: { [key]: value }, parse: parseFlag(key), fields: switchField(key, title) })
    /** The control of a whole module: Off, only watch or act */
    const power = (kind: "automod" | "security", title: string) => (
        <ConfigForm<"moderation">
            {...common}
            title={title}
            description=""
            fieldLabels={{ power: title }}
            snapshot={{ revision, values: { power: powerOf(settings[`${kind}Enabled`], settings[`${kind}Mode`]) } }}
            data={data}
            operation={(values, _, now) => ({
                type: "settings",
                patch: powerPatch(kind, values.power as Power, now.settings),
            })}
            expectedBase={(_, op, now) =>
                op.type === "settings" ? pickBase(now.settings as Record<string, unknown>, op.patch) : undefined
            }
            fields={(values, edit, disabled) => (
                <Choices
                    slim
                    hideLabel
                    label={title}
                    value={String(values.power)}
                    options={powers}
                    disabled={disabled}
                    onChange={(value) => edit("power", value)}
                />
            )}
        />
    )

    const staffIds = new Set(staffScopes.flatMap((scope) => settings.staffRoleIds[scope]))
    const savedRules = rules.filter((rule) => !props.removedDefinitions?.includes(`rule:${rule.name}`))
    const level = levels.find((entry) => entry.value === String(settings.defcon))!
    const short = (names: readonly string[]) =>
        names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", ")
    const limitWaits = limit.warningPenaltyEnabled && settings.automodMode !== "enforce"

    return (
        <div className="role-section">
            <Guards
                name="Emergency level"
                note={settings.defcon === 3 ? undefined : level.effect}
                tone={settings.defcon === 1 ? "danger" : settings.defcon === 2 ? "warn" : undefined}
                control={
                    <div className="guards-level">
                        {settingsForm({
                            title: "Emergency level",
                            values: { defcon: String(settings.defcon) },
                            parse: parseLevel,
                            fieldLabels: { defcon: "Level (DEFCON)" },
                            fieldWords: { defcon: wordsOf(levels) },
                            fields: (values, edit, disabled) => (
                                <>
                                    <OwnerNote section={props} />
                                    <Choices
                                        slim
                                        hideLabel
                                        label="Emergency level"
                                        value={String(values.defcon)}
                                        options={levels}
                                        disabled={disabled}
                                        onChange={(value) => edit("defcon", value)}
                                    />
                                    <p className="field-help level-effect" role="status">
                                        {levels.map((entry) => (
                                            <span
                                                key={entry.value}
                                                aria-hidden={
                                                    entry.value !== values.defcon ||
                                                    values.defcon === String(settings.defcon) ||
                                                    undefined
                                                }
                                            >
                                                {entry.effect}
                                            </span>
                                        ))}
                                    </p>
                                </>
                            ),
                        })}
                    </div>
                }
            >
                {props.openSection && (
                    <p className="guards-away">
                        <span>To close the whole server at once</span>
                        <button type="button" className="secondary" onClick={() => props.openSection?.("lockdown")}>
                            Go to Lockdown
                        </button>
                    </p>
                )}
            </Guards>

            <Guards name="Spam and link filters" control={power("automod", "Spam and link filters")}>
                {rules.map((rule) => {
                    const { missing, card } = rowCard(common, props.removedDefinitions, `rule:${rule.name}`)
                    return (
                        <Guard
                            key={rule.name}
                            row={`rule:${rule.name}`}
                            name={rule.name === rule.type ? filters[rule.type].label : plainName(rule.name)}
                            value={filterAction(rule)}
                            control={
                                <ConfigForm<"moderation">
                                    {...card}
                                    draftKey={`switch:${rule.name}`}
                                    title={`Filter ${rule.name}: On`}
                                    description=""
                                    snapshot={{ revision, values: { enabled: rule.enabled } }}
                                    operation={(values) => ({
                                        type: "rule-update",
                                        name: rule.name,
                                        patch: { enabled: Boolean(values.enabled) },
                                    })}
                                    expectedBase={(meta) => ({ enabled: Boolean(meta.baseValues.enabled) })}
                                    fields={switchField("enabled", `Filter ${rule.name}`)}
                                />
                            }
                        >
                            {() => (
                                <>
                                    {missing && <LeftPages />}
                                    <ConfigForm<"moderation">
                                        {...card}
                                        title={`Filter: ${rule.name}`}
                                        description=""
                                        fieldLabels={ruleLabels(rule.type)}
                                        fieldWords={ruleWords(rule.type)}
                                        snapshot={{ revision, values: ruleValues(rule) }}
                                        operation={(values, meta) => {
                                            const { name, type: _type, ...all } = ruleValue(values)
                                            const patch = meta.dirtyKeys.size
                                                ? Object.fromEntries(
                                                      Object.entries(all).filter(([key]) => meta.dirtyKeys.has(key)),
                                                  )
                                                : all
                                            return { type: "rule-update", name, patch }
                                        }}
                                        expectedBase={(meta, op) => {
                                            if (op.type !== "rule-update") return undefined
                                            const { name: _name, type: _type, ...base } = ruleValue(meta.baseValues)
                                            return pickBase(base as Record<string, unknown>, op.patch)
                                        }}
                                        fields={(values, edit, disabled) => (
                                            <FilterFields
                                                values={values}
                                                edit={edit}
                                                disabled={disabled}
                                                existing={rule}
                                                props={props}
                                            />
                                        )}
                                    />
                                    <ConfigForm<"moderation">
                                        {...card}
                                        title={`Delete filter: ${rule.name}`}
                                        description=""
                                        submitUnchanged
                                        snapshot={{ revision, values: {}, context: rule }}
                                        operation={() => ({ type: "rule-delete", name: rule.name })}
                                        submitLabel="Delete filter"
                                        fields={() => null}
                                    />
                                </>
                            )}
                        </Guard>
                    )
                })}
                {remote.nextCursors?.rules && (
                    <button
                        type="button"
                        className="secondary"
                        disabled={props.loadingPage}
                        onClick={() => props.loadPage?.("rules", remote.nextCursors!.rules!)}
                    >
                        Show more filters
                    </button>
                )}
                <NewItem label="Add a filter" draftKey="New filter" open={!rules.length}>
                    <ConfigForm<"moderation">
                        {...common}
                        title="New filter"
                        description=""
                        snapshot={{ revision, values: ruleValues() }}
                        submitLabel="Add filter"
                        operation={(values) => {
                            const rule = { ...ruleValue(values), enabled: true }
                            if (savedRules.some((saved) => saved.name === rule.name))
                                throw new FormInputError(
                                    `A filter named ${rule.name} exists. Give this one another name`,
                                )
                            return { type: "rule-create", rule }
                        }}
                        fields={(values, edit, disabled) => (
                            <FilterFields values={values} edit={edit} disabled={disabled} props={props} />
                        )}
                    />
                </NewItem>
                <Guard
                    name="Check bots and webhooks too"

                    control={flag(
                        "automodBotMessagesEnabled",
                        "Check bots and webhooks",
                        settings.automodBotMessagesEnabled,
                    )}
                />
            </Guards>

            <Guards name="When someone joins" control={power("security", "Join checks")}>
                <Guard
                    name="Many people at once"
                    value={`${settings.joinThreshold} in ${spell(settings.joinWindowSeconds)}`}
                    control={flag("joinEnabled", "Many people at once", settings.joinEnabled)}
                >
                    {settingsForm({
                        title: "A flood of joins",
                        values: {
                            joinThreshold: String(settings.joinThreshold),
                            joinWindowSeconds: String(settings.joinWindowSeconds),
                            joinPauseInvites: accounts.joinPauseInvites,
                            joinDefcon2: settings.joinDefcon2,
                        },
                        parse: parseJoins,
                        fieldLabels: {
                            joinThreshold: "People",
                            joinWindowSeconds: "Within",
                            joinPauseInvites: "Pause invites",
                            joinDefcon2: "Raise the emergency level",
                        },
                        fieldWords: { joinWindowSeconds: lengthWords() },
                        fields: (values, edit, disabled) => (
                            <>
                                <div className="field-pair">
                                    <NumberField
                                        label="People"
                                        value={String(values.joinThreshold)}
                                        onChange={(value) => edit("joinThreshold", value)}
                                        disabled={disabled}
                                        min={2}
                                        max={100}
                                    />
                                    <DurationField
                                        label="Within"
                                        value={String(values.joinWindowSeconds)}
                                        onChange={(value) => edit("joinWindowSeconds", value)}
                                        disabled={disabled}
                                        min={1}
                                        max={300}
                                        choices={[10, 30, 60, 300]}
                                    />
                                </div>
                                <Check
                                    label="Pause all invites"
                                    help="They stay paused until someone turns them on again in Fluxer"
                                    checked={Boolean(values.joinPauseInvites)}
                                    disabled={disabled}
                                    onChange={(value) => edit("joinPauseInvites", value)}
                                />
                                <Check
                                    label="Raise the emergency level to staff only"
                                    checked={Boolean(values.joinDefcon2)}
                                    disabled={disabled}
                                    onChange={(value) => edit("joinDefcon2", value)}
                                />
                            </>
                        ),
                    })}
                </Guard>
                <Guard
                    name="Suspicious accounts"
                    value={
                        accounts.altAction === "log"
                            ? "Only write it down"
                            : `${accounts.altAction === "jail" ? "Jail" : "Time out"} for ${spell(accounts.altQuarantineSeconds)}`
                    }
                    control={flag("altGuardEnabled", "Suspicious accounts", accounts.altGuardEnabled)}
                >
                    {settingsForm({
                        title: "Signs of a fake account",
                        values: {
                            altMinAccountAgeHours: String(accounts.altMinAccountAgeHours),
                            altRequireAvatar: accounts.altRequireAvatar,
                            altFlagSpammer: accounts.altFlagSpammer,
                            altBanEvaderNames: accounts.altBanEvaderNames,
                            altSuspiciousNames: accounts.altSuspiciousNames,
                            altAction: accounts.altAction,
                            altQuarantineSeconds: String(accounts.altQuarantineSeconds),
                        },
                        parse: parseAccounts,
                        fieldLabels: {
                            altMinAccountAgeHours: "Account younger than",
                            altRequireAvatar: "No profile picture",
                            altFlagSpammer: "Marked as a spammer by Fluxer",
                            altBanEvaderNames: "Name like a recently banned member",
                            altSuspiciousNames: "Hidden letters or bait in the name",
                            altAction: "What happens",
                            altQuarantineSeconds: "For how long",
                        },
                        fieldWords: {
                            altMinAccountAgeHours: (value) =>
                                value === "0" ? "Any age is fine" : lengthWords(3600)(value),
                            altAction: wordsOf(accountActions),
                            altQuarantineSeconds: lengthWords(),
                        },
                        fields: (values, edit, disabled) => (
                            <>
                                <DurationField
                                    label="Account younger than"
                                    value={String(values.altMinAccountAgeHours)}
                                    onChange={(value) => edit("altMinAccountAgeHours", value)}
                                    disabled={disabled}
                                    min={0}
                                    max={8760}
                                    per={3600}
                                    zero="Any age is fine"
                                    choices={[12, 24, 72, 168, 720]}
                                />
                                <div className="guard-checks">
                                    {(
                                        [
                                            ["altFlagSpammer", "Marked as a spammer by Fluxer"],
                                            ["altBanEvaderNames", "Name like a recently banned or jailed member"],
                                            ["altSuspiciousNames", "Hidden letters or bait in the name"],
                                            ["altRequireAvatar", "No profile picture"],
                                        ] as const
                                    ).map(([key, label]) => (
                                        <Check
                                            key={key}
                                            label={label}
                                            checked={Boolean(values[key])}
                                            disabled={disabled}
                                            onChange={(value) => edit(key, value)}
                                        />
                                    ))}
                                </div>
                                <Choices
                                    label="What happens"
                                    value={String(values.altAction)}
                                    onChange={(value) => edit("altAction", value)}
                                    disabled={disabled}
                                    options={accountActions}
                                />
                                {values.altAction !== "log" && (
                                    <DurationField
                                        label="For how long"
                                        value={String(values.altQuarantineSeconds)}
                                        onChange={(value) => edit("altQuarantineSeconds", value)}
                                        disabled={disabled}
                                        min={60}
                                        max={604800}
                                        choices={[600, 3600, 21600, 86400, 604800]}
                                    />
                                )}
                            </>
                        ),
                    })}
                </Guard>
                <Guard
                    name="Limits right after joining"
                    value={spell(probation.probationMinutes * 60)}
                    control={flag("probationEnabled", "First minutes", probation.probationEnabled)}
                >
                    {settingsForm({
                        title: "The first minutes of a new member",
                        values: {
                            probationMinutes: String(probation.probationMinutes),
                            probationBlockLinks: probation.probationBlockLinks,
                            probationBlockInvites: probation.probationBlockInvites,
                            probationBlockAttachments: probation.probationBlockAttachments,
                            probationBlockForwards: probation.probationBlockForwards,
                            probationAction: probation.probationAction,
                            probationDurationSeconds: String(probation.probationDurationSeconds),
                            probationExemptRoleIds: JSON.stringify(probation.probationExemptRoleIds),
                        },
                        parse: parseProbation,
                        fieldLabels: {
                            probationMinutes: "After joining, for",
                            probationBlockLinks: "Links",
                            probationBlockInvites: "Server invites",
                            probationBlockAttachments: "Files",
                            probationBlockForwards: "Forwarded messages",
                            probationAction: "What happens",
                            probationDurationSeconds: "Time out for",
                            probationExemptRoleIds: "Not for these roles",
                        },
                        fieldWords: {
                            probationMinutes: lengthWords(60),
                            probationAction: wordsOf(newcomerActions),
                            probationDurationSeconds: lengthWords(),
                        },
                        fields: (values, edit, disabled) => (
                            <>
                                <DurationField
                                    label="After joining, for"
                                    value={String(values.probationMinutes)}
                                    onChange={(value) => edit("probationMinutes", value)}
                                    disabled={disabled}
                                    min={1}
                                    max={10080}
                                    per={60}
                                    choices={[10, 30, 60, 1440, 10080]}
                                />
                                <fieldset className="guard-checks">
                                    <legend>Not allowed</legend>
                                    {(
                                        [
                                            ["probationBlockLinks", "Links"],
                                            ["probationBlockInvites", "Server invites"],
                                            ["probationBlockAttachments", "Files"],
                                            ["probationBlockForwards", "Forwarded messages"],
                                        ] as const
                                    ).map(([key, label]) => (
                                        <Check
                                            key={key}
                                            label={label}
                                            checked={Boolean(values[key])}
                                            disabled={disabled}
                                            onChange={(value) => edit(key, value)}
                                        />
                                    ))}
                                </fieldset>
                                <Choices
                                    label="What happens"
                                    value={String(values.probationAction)}
                                    onChange={(value) => edit("probationAction", value)}
                                    disabled={disabled}
                                    options={newcomerActions}
                                />
                                {values.probationAction === "timeout" && (
                                    <DurationField
                                        label="Time out for"
                                        value={String(values.probationDurationSeconds)}
                                        onChange={(value) => edit("probationDurationSeconds", value)}
                                        disabled={disabled}
                                        min={60}
                                        max={86400}
                                        choices={[600, 3600, 21600, 86400]}
                                    />
                                )}
                                <SearchPicker
                                    {...picks}
                                    label="Not for these roles"
                                    options={roles}
                                    multiple
                                    value={listOf(values.probationExemptRoleIds)}
                                    disabled={disabled}
                                    onChange={(ids) => edit("probationExemptRoleIds", JSON.stringify(ids))}
                                />
                            </>
                        ),
                    })}
                </Guard>
                <Guard
                    name="Trap channels for spam bots"
                    value={short(settings.honeypotChannelIds.map(channelName)) || "No channel yet"}
                    warn={settings.honeypotEnabled && !settings.honeypotChannelIds.length}
                    control={flag("honeypotEnabled", "Trap channels", settings.honeypotEnabled)}
                >
                    {settingsForm({
                        title: "Channels that are traps",
                        values: { honeypotChannelIds: JSON.stringify(settings.honeypotChannelIds) },
                        parse: parseTraps,
                        fieldLabels: { honeypotChannelIds: "Trap channels" },
                        fields: (values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    {...picks}
                                    label="Trap channels"
                                    options={messageChannels(props.catalog)}
                                    multiple
                                    value={listOf(values.honeypotChannelIds)}
                                    disabled={disabled}
                                    onChange={(ids) => edit("honeypotChannelIds", JSON.stringify(ids))}
                                />
                                <p className="field-help">Whoever writes there is timed out for 15 minutes</p>
                            </>
                        ),
                    })}
                </Guard>
                <Guard
                    name="Watchlist"
                    value={
                        watchlist.length ? `${watchlist.length}${remote.nextCursors?.watchlist ? "+" : ""}` : undefined
                    }
                    control={flag("watchlistEnabled", "Watchlist", settings.watchlistEnabled)}
                >
                    {watchlist.map((entry) => {
                        const { missing, card } = rowCard(common, props.removedDefinitions, `watchlist:${entry.userId}`)
                        return (
                            <Guard
                                key={entry.userId}
                                row={`watchlist:${entry.userId}`}
                                name={entry.userId}
                                value={entry.reason}
                            >
                                {() => (
                                    <>
                                        {missing && <LeftPages />}
                                        <ConfigForm<"moderation">
                                            {...card}
                                            title={`Watched member: ${entry.userId}`}
                                            description=""
                                            snapshot={{ revision, values: { reason: entry.reason } }}
                                            operation={(values) => ({
                                                type: "watchlist-add",
                                                userId: entry.userId,
                                                reason: String(values.reason),
                                            })}
                                            fields={(values, edit, disabled) => (
                                                <ReasonField values={values} edit={edit} disabled={disabled} />
                                            )}
                                        />
                                        <ConfigForm<"moderation">
                                            {...card}
                                            title={`Stop watching: ${entry.userId}`}
                                            description=""
                                            submitUnchanged
                                            snapshot={{ revision, values: {}, context: entry }}
                                            submitLabel="Remove from the list"
                                            operation={() => ({ type: "watchlist-remove", userId: entry.userId })}
                                            fields={() => null}
                                        />
                                    </>
                                )}
                            </Guard>
                        )
                    })}
                    {remote.nextCursors?.watchlist && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={props.loadingPage}
                            onClick={() => props.loadPage?.("watchlist", remote.nextCursors!.watchlist!)}
                        >
                            Show more people
                        </button>
                    )}
                    <ConfigForm<"moderation">
                        {...common}
                        title="Watch someone"
                        description=""
                        snapshot={{ revision, values: { userId: "", reason: "" } }}
                        submitLabel="Add to the list"
                        operation={(values) => ({
                            type: "watchlist-add",
                            userId: idValue(values.userId, "member ID"),
                            reason: String(values.reason),
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <MemberField
                                    required
                                    value={String(values.userId)}
                                    disabled={disabled}
                                    onChange={(value) => edit("userId", value)}
                                />
                                <ReasonField values={values} edit={edit} disabled={disabled} />
                            </>
                        )}
                    />
                </Guard>
            </Guards>

            <Guards name="Staff">
                <Guard
                    name={`${["warn", "mute", "kick", "ban"].map((word) => prefix + word).join(", ")} and more in chat`}

                    control={flag("manualModerationEnabled", "Staff commands", settings.manualModerationEnabled)}
                />
                <Guard name="Who is staff" value={short(Array.from(staffIds, roleName)) || "Administrators only"}>
                    {settingsForm({
                        title: "Staff roles",
                        values: Object.fromEntries(
                            staffScopes.map((scope) => [
                                `staff:${scope}`,
                                JSON.stringify(settings.staffRoleIds[scope]),
                            ]),
                        ),
                        parse: parseStaff,
                        fieldLabels: Object.fromEntries(
                            staffScopes.map((scope) => [`staff:${scope}`, staffJobs[scope]]),
                        ),
                        fields: (values, edit, disabled) => (
                            <>
                                <OwnerNote section={props} />
                                <StaffFields
                                    values={values}
                                    edit={edit}
                                    disabled={disabled}
                                    picks={{ ...picks, options: roles }}
                                />
                            </>
                        ),
                    })}
                </Guard>
                <Guard
                    name={`After ${plural(limit.warningPenaltyCount, "warning")} in ${plural(limit.warningPenaltyDays, "day")}`}
                    value={limitWaits ? "Only written down" : `Time out for ${spell(limit.warningPenaltySeconds)}`}
                    warn={limitWaits}
                    control={flag("warningPenaltyEnabled", "Warning limit", limit.warningPenaltyEnabled)}
                >
                    {settingsForm({
                        title: "How many warnings are too many",
                        values: {
                            warningPenaltyCount: String(limit.warningPenaltyCount),
                            warningPenaltyDays: String(limit.warningPenaltyDays),
                            warningPenaltySeconds: String(limit.warningPenaltySeconds),
                        },
                        parse: parseWarnings,
                        fieldLabels: {
                            warningPenaltyCount: "Warnings",
                            warningPenaltyDays: "Within",
                            warningPenaltySeconds: "Time out for",
                        },
                        fieldWords: { warningPenaltyDays: lengthWords(86400), warningPenaltySeconds: lengthWords() },
                        fields: (values, edit, disabled) => (
                            <div className="field-pair">
                                <NumberField
                                    label="Warnings"
                                    value={String(values.warningPenaltyCount)}
                                    onChange={(value) => edit("warningPenaltyCount", value)}
                                    disabled={disabled}
                                    min={2}
                                    max={20}
                                />
                                <DurationField
                                    label="Within"
                                    value={String(values.warningPenaltyDays)}
                                    onChange={(value) => edit("warningPenaltyDays", value)}
                                    disabled={disabled}
                                    min={1}
                                    max={365}
                                    per={86400}
                                    choices={[7, 14, 30, 90, 365]}
                                />
                                <DurationField
                                    label="Time out for"
                                    value={String(values.warningPenaltySeconds)}
                                    onChange={(value) => edit("warningPenaltySeconds", value)}
                                    disabled={disabled}
                                    min={1}
                                    max={31536000}
                                    choices={[600, 3600, 21600, 86400, 604800]}
                                />
                            </div>
                        ),
                    })}
                    {/* The limit follows the filters' own choice between watching and acting */}
                    {settings.automodMode !== "enforce" &&
                        (settings.automodEnabled ? (
                            <p className="notice" role="status">
                                This only writes things down until the filters above are set to Act
                            </p>
                        ) : (
                            <ConfigForm<"moderation">
                                {...common}
                                title="Let the warning limit act"
                                description=""
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: settings.automodEnabled }}
                                submitLabel="Let the limit time members out"
                                operation={() => ({ type: "settings", patch: { automodMode: "enforce" } })}
                                expectedBase={() => ({ automodMode: settings.automodMode })}
                                fields={() => null}
                            />
                        ))}
                </Guard>
                <Guard name="What a punished member reads">
                    <NoticeScene appeals={appeals} look={props} />
                </Guard>
                <Guard
                    name="Members can appeal a punishment"

                    control={flag("appealsEnabled", "Appeals", settings.appealsEnabled)}
                />
                <Guard
                    name="Staff log"
                    value={settings.logChannelId ? channelName(settings.logChannelId) : "No channel yet"}
                    warn={!settings.logChannelId}
                    control={
                        props.openSection && (
                            <button
                                type="button"
                                className="secondary"
                                aria-label={`${settings.logChannelId ? "Change" : "Choose"} the staff log channel`}
                                onClick={() => props.openSection?.("logs")}
                            >
                                {settings.logChannelId ? "Change" : "Choose"}
                            </button>
                        )
                    }
                />
                <Guard
                    name="Case files"
                    value={
                        settings.caseRetentionDays
                            ? `Kept for ${plural(settings.caseRetentionDays, "day")}`
                            : "Kept until erased"
                    }
                >
                    {settingsForm({
                        title: "How long cases are kept",
                        values: {
                            keepCases: settings.caseRetentionDays ? "days" : "keep",
                            caseRetentionDays: String(settings.caseRetentionDays ?? 180),
                        },
                        parse: parseKeep,
                        fieldLabels: { keepCases: "Keep cases", caseRetentionDays: "Keep cases for" },
                        fieldWords: { keepCases: wordsOf(keeping), caseRetentionDays: lengthWords(86400) },
                        fields: (values, edit, disabled) => (
                            <>
                                <Choices
                                    label="Keep cases"
                                    value={String(values.keepCases)}
                                    onChange={(value) => edit("keepCases", value)}
                                    disabled={disabled}
                                    options={keeping}
                                />
                                {values.keepCases === "days" && (
                                    <DurationField
                                        label="Delete cases after"
                                        value={String(values.caseRetentionDays)}
                                        onChange={(value) => edit("caseRetentionDays", value)}
                                        disabled={disabled}
                                        min={1}
                                        max={3650}
                                        per={86400}
                                        choices={[30, 90, 180, 365]}
                                    />
                                )}
                            </>
                        ),
                    })}
                    <ConfigForm<"moderation">
                        {...common}
                        connected={connected && owner}
                        title="Who reads cases here"
                        description=""
                        fieldLabels={{ roleId: "Role that may read cases here" }}
                        snapshot={{ revision, values: { roleId: privateDataRoleId ?? "" } }}
                        operation={(values) => ({
                            type: "private-role",
                            roleId: values.roleId ? idValue(values.roleId, "role") : null,
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    {...picks}
                                    label="Role that may read cases on this website"
                                    options={roles}
                                    value={values.roleId ? [String(values.roleId)] : []}
                                    disabled={disabled || !owner}
                                    onChange={(ids) => edit("roleId", ids[0] ?? "")}
                                />
                                {!owner && <p className="field-help">Only the server owner can change this</p>}
                            </>
                        )}
                    />
                </Guard>
            </Guards>
        </div>
    )
}

function ReasonField({ values, edit, disabled }: { values: FormValues; edit: Edit; disabled: boolean }) {
    return (
        <label>
            Why
            <textarea
                required
                rows={2}
                maxLength={512}
                value={String(values.reason)}
                disabled={disabled}
                onChange={(event) => edit("reason", event.target.value)}
            />
        </label>
    )
}

/** Most servers have one set of staff roles, so one field fills all five jobs until a server tells them apart */
function StaffFields({
    values,
    edit,
    disabled,
    picks,
}: {
    values: FormValues
    edit: Edit
    disabled: boolean
    picks: Omit<Parameters<typeof SearchPicker>[0], "label" | "value" | "onChange">
}) {
    const same = staffScopes.every((scope) => values[`staff:${scope}`] === values["staff:moderation"])
    const [apart, setApart] = useState(!same)
    const picker = (label: string, scope: StaffClass, scopes: readonly StaffClass[]) => (
        <SearchPicker
            {...picks}
            key={scope}
            label={label}
            multiple
            value={listOf(values[`staff:${scope}`])}
            disabled={disabled}
            onChange={(ids) => scopes.forEach((each) => edit(`staff:${each}`, JSON.stringify(ids)))}
        />
    )
    return (
        <>
            {apart || !same ? (
                staffScopes.map((scope) => picker(staffJobs[scope], scope, [scope]))
            ) : (
                <>
                    {picker("Staff roles", "moderation", staffScopes)}
                    <button type="button" className="quiet" onClick={() => setApart(true)}>
                        Different roles for each job
                    </button>
                </>
            )}
        </>
    )
}

// An invalid value still needs a visible field if the filter's kind or action changes
const validNumber = (value: FormValues[string] | undefined, min: number, max: number) =>
    typeof value === "string" && /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max
const lists: Partial<Record<AutomodRule["type"], { label: string; placeholder?: string }>> = {
    words: { label: "Words and phrases", placeholder: "free nitro\nscam*" },
    domains: { label: "Websites", placeholder: "example.org" },
    invites: { label: "What counts as an invite" },
    "deceptive-links": { label: "Your own websites to protect from copies", placeholder: "example.org" },
    attachments: { label: "File types", placeholder: "zip" },
}
const ruleActions = [
        { value: "delete", label: "Delete the message" },
        { value: "warn", label: "Warn the member" },
        { value: "timeout", label: "Time out", about: "Deletes the message too" },
        { value: "log", label: "Only write it down" },
    ],
    fileModes = [
        { value: "block", label: "Dangerous files and the types below" },
        { value: "allow", label: "Everything except the types below" },
    ],
    websiteModes = [
        { value: "block", label: "The websites below" },
        { value: "allow", label: "Every website except those below" },
    ]
const ruleLabels = (type: AutomodRule["type"]): Record<string, string> => ({
        threshold: counted[type] ?? "Count",
        windowSeconds: "Within",
        durationSeconds: "Time out for",
        patterns: lists[type]?.label ?? "List",
        domainMode: "Which ones",
        action: "What happens",
        channelIds: "Only in these channels",
        exemptChannelIds: "Not in these channels",
        exemptRoleIds: "Not for these roles",
    }),
    ruleWords = (type: AutomodRule["type"]): FieldWords => ({
        windowSeconds: lengthWords(),
        durationSeconds: lengthWords(),
        domainMode: wordsOf(type === "attachments" ? fileModes : websiteModes),
        action: wordsOf(ruleActions),
        channelIds: { "[]": "All channels" },
    })
function FilterFields({
    values,
    edit,
    disabled,
    existing,
    props,
}: {
    values: FormValues
    edit: Edit
    disabled: boolean
    existing?: AutomodRule
    props: ConfigSectionProps<"moderation">
}) {
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        channels = messageChannels(props.catalog),
        roles = selectableRoles(props.catalog),
        type = values.type as AutomodRule["type"],
        countLabel = counted[type],
        list = lists[type],
        { settings } = props.remote.data,
        // The switches of the page count as they stand, also before they are saved
        power = useDrafted<string>(
            "Spam and link filters",
            "power",
            powerOf(settings.automodEnabled, settings.automodMode),
        ),
        appeals = useDrafted<boolean>("Appeals", "appealsEnabled", settings.appealsEnabled)
    // A new kind starts from its usual amounts, and keeps a list the person already wrote
    const choose = (next: AutomodRule["type"]) => {
        const start = filters[next].start,
            untouched = values.patterns === JSON.stringify(filters[type].start?.patterns ?? [])
        edit("type", next)
        edit("threshold", String(start?.threshold ?? 5))
        edit("windowSeconds", String(start?.windowSeconds ?? 10))
        if (untouched) edit("patterns", JSON.stringify(start?.patterns ?? []))
    }
    return (
        <>
            {!existing && (
                <Choices
                    tiles
                    label="What to stop"
                    value={type}
                    disabled={disabled}
                    onChange={(value) => choose(value as AutomodRule["type"])}
                    options={Object.entries(filters).map(([value, { label }]) => ({ value, label }))}
                />
            )}
            <div className="field-pair">
                {(countLabel || !validNumber(values.threshold, leastCount(type), 100)) && (
                    <NumberField
                        label={countLabel ?? "Count"}
                        value={String(values.threshold)}
                        onChange={(value) => edit("threshold", value)}
                        disabled={disabled}
                        min={leastCount(type)}
                        max={100}
                    />
                )}
                {((countLabel && type !== "mentions") || !validNumber(values.windowSeconds, 1, 300)) && (
                    <DurationField
                        label="Within"
                        value={String(values.windowSeconds)}
                        onChange={(value) => edit("windowSeconds", value)}
                        disabled={disabled}
                        min={1}
                        max={300}
                        choices={[5, 10, 15, 30, 60, 300]}
                    />
                )}
            </div>
            {(type === "attachments" || type === "domains") && (
                <Choices
                    label="Which ones"
                    value={String(values.domainMode)}
                    onChange={(value) => edit("domainMode", value)}
                    disabled={disabled}
                    options={type === "attachments" ? fileModes : websiteModes}
                />
            )}
            {(list || values.patterns !== "[]") && (
                <StringList
                    label={list?.label ?? "List"}
                    value={String(values.patterns)}
                    onChange={(value) => edit("patterns", value)}
                    disabled={disabled}
                    max={1000}
                    maxLength={200}
                    placeholder={list?.placeholder}
                />
            )}
            <Choices
                label="What happens"
                value={String(values.action)}
                onChange={(value) => edit("action", value)}
                disabled={disabled}
                options={ruleActions}
            />
            {(values.action === "timeout" || !validNumber(values.durationSeconds, 1, 31536000)) && (
                <DurationField
                    label="Time out for"
                    value={String(values.durationSeconds)}
                    onChange={(value) => edit("durationSeconds", value)}
                    disabled={disabled}
                    min={1}
                    max={31536000}
                    choices={[60, 600, 3600, 86400, 604800]}
                />
            )}
            <FilterScene
                filter={{
                    type,
                    patterns:
                        type === "domains" || type === "deceptive-links"
                            ? listOf(values.patterns).map(websiteName)
                            : listOf(values.patterns),
                    domainMode: values.domainMode as AutomodRule["domainMode"],
                    threshold: Number(values.threshold),
                    windowSeconds: Number(values.windowSeconds),
                    action: values.action as AutomodRule["action"],
                    durationSeconds: Number(values.durationSeconds),
                }}
                channel={channels.find((channel) => channel.id === listOf(values.channelIds)[0])?.name}
                power={power as Power}
                appeals={appeals}
                look={props}
            />
            <details>
                <summary>More options</summary>
                <div className="guard-fold">
                    {!existing && (
                        <NameField
                            label="Name"
                            placeholder={type}
                            value={String(values.name)}
                            disabled={disabled}
                            onChange={(value) => edit("name", value)}
                        />
                    )}
                    <SearchPicker
                        {...picks}
                        label="Only in these channels"
                        options={channels}
                        multiple
                        value={listOf(values.channelIds)}
                        disabled={disabled}
                        onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
                    />
                    <SearchPicker
                        {...picks}
                        label="Not in these channels"
                        options={channels}
                        multiple
                        value={listOf(values.exemptChannelIds)}
                        disabled={disabled}
                        onChange={(ids) => edit("exemptChannelIds", JSON.stringify(ids))}
                    />
                    <SearchPicker
                        {...picks}
                        label="Not for these roles"
                        options={roles}
                        multiple
                        value={listOf(values.exemptRoleIds)}
                        disabled={disabled}
                        onChange={(ids) => edit("exemptRoleIds", JSON.stringify(ids))}
                    />
                    <NumberField
                        label="Priority, the higher acts first"
                        value={String(values.priority)}
                        onChange={(value) => edit("priority", value)}
                        disabled={disabled}
                        min={-100}
                        max={100}
                    />
                    {type === "attachments" && <AttachmentPreview values={values} props={props} existing={existing} />}
                </div>
            </details>
        </>
    )
}

// A made-up upload only. It uses the matcher of the real filter, with no message or member data
function AttachmentPreview({
    values,
    props,
    existing,
}: {
    values: FormValues
    props: ConfigSectionProps<"moderation">
    existing: AutomodRule | undefined
}) {
    const [filename, setFilename] = useState("sample.exe")
    const [channel, setChannel] = useState("")
    const [role, setRole] = useState("")
    const { settings, rules } = props.remote.data
    const samples = new Set(["sample.exe", "sample.zip", "sample.png", "sample.pdf", "no-extension", filename])
    for (const pattern of listOf(values.patterns)) {
        if (isValidAttachmentExtension(pattern)) samples.add(`sample.${normalizeAttachmentExtension(pattern)}`)
    }
    const saved = rules.filter(
        (rule) => rule.type === "attachments" && !props.removedDefinitions?.includes(`rule:${rule.name}`),
    )
    const result = (candidates: AutomodRule[]) => {
        if (!settings.automodEnabled) return "Nothing, the filters are off"
        if (
            !channel &&
            candidates.some((rule) => rule.enabled && (rule.channelIds.length || rule.exemptChannelIds.length))
        )
            return "Choose a channel"
        if (role && Object.values(settings.staffRoleIds).some((ids) => ids.includes(role)))
            return "Nothing, staff are never filtered"
        const hit = candidates
            .filter(
                (rule) =>
                    rule.enabled &&
                    (!rule.channelIds.length || rule.channelIds.includes(channel)) &&
                    !rule.exemptChannelIds.includes(channel) &&
                    !rule.exemptRoleIds.includes(role) &&
                    matchesAttachmentRule([{ filename }], rule.patterns, rule.domainMode),
            )
            .sort((a, b) => b.priority - a.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0]
        if (!hit) return "Nothing"
        return `${filterAction(hit)}, by ${hit.name}${settings.automodMode === "dry-run" && hit.action !== "log" ? ". Only written down while the filters watch" : ""}`
    }
    function previewDraft() {
        try {
            const draft = { ...ruleValue(values), enabled: existing?.enabled ?? true }
            if (!existing && rules.some((rule) => rule.name === draft.name)) return "Give the filter another name"
            return result([...saved.filter((rule) => rule.name !== draft.name), draft])
        } catch (error) {
            if (error instanceof FormInputError) return error.message
            throw error
        }
    }
    return (
        <fieldset className="mapping-row">
            <legend>Try it</legend>
            <ChoiceField
                label="A member uploads"
                value={filename}
                disabled={false}
                onChange={setFilename}
                options={Array.from(samples, (value) => ({ value, label: value }))}
            />
            <SearchPicker
                label="In channel"
                options={messageChannels(props.catalog)}
                value={channel ? [channel] : []}
                onChange={(ids) => setChannel(ids[0] ?? "")}
            />
            <SearchPicker
                label="With role"
                options={selectableRoles(props.catalog)}
                value={role ? [role] : []}
                onChange={(ids) => setRole(ids[0] ?? "")}
            />
            <div role="status">
                <p>Now: {result(saved)}</p>
                <p>
                    <strong>With this edit: {previewDraft()}</strong>
                </p>
            </div>
        </fieldset>
    )
}
