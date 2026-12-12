import { useState } from "react"
import { PolicyForms, PolicyGroup } from "./policy-group"
import { SERVER_ROLES, STRUCTURE_CHANNELS } from "@neonflux/contracts/common"
import { altGuardSettings, probationSettings, warningLimit } from "@neonflux/contracts/moderation"
import type {
    AltGuardAction,
    AutomodRule,
    ModerationSettings,
    ProbationAction,
    StaffClass,
} from "@neonflux/contracts/moderation"
import {
    DANGEROUS_ATTACHMENT_EXTENSIONS,
    isValidAttachmentExtension,
    matchesAttachmentRule,
    normalizeAttachmentExtension,
} from "@neonflux/contracts/security-guards"
import { ConfigForm, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField, StringList } from "./configuration-fields"
import { idValue, idsValue, nameValue, numberValue, stringsValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { messageChannels, publicationChannels, selectableRoles } from "./catalog-options"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { DisclosureCollapse } from "./neonflux-art"

const WARNING_LIMIT_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "relaxed",
        label: "Light touch",
        summary: "5 warnings in 30d · 30m timeout",
        values: { enabled: true, count: "5", days: "30", seconds: "1800" },
    },
    {
        id: "balanced",
        label: "Balanced guard",
        summary: "3 warnings in 30d · 1h timeout",
        values: { enabled: true, count: "3", days: "30", seconds: "3600" },
    },
    {
        id: "strict",
        label: "Strict defense",
        summary: "2 warnings in 30d · 6h timeout",
        values: { enabled: true, count: "2", days: "30", seconds: "21600" },
    },
]
const AUTOMOD_POLICY_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "light",
        label: "Light touch",
        summary: "Dry run · log matches only",
        values: { enabled: true, mode: "dry-run", bots: false },
    },
    {
        id: "balanced",
        label: "Balanced guard",
        summary: "Enforce rules · skip bots",
        values: { enabled: true, mode: "enforce", bots: false },
    },
    {
        id: "strict",
        label: "Strict defense",
        summary: "Enforce rules · check webhooks and bots",
        values: { enabled: true, mode: "enforce", bots: true },
    },
]
const SECURITY_POLICY_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "light",
        label: "Light touch",
        summary: "Security on · join-burst off",
        values: { enabled: true, mode: "enforce", joinEnabled: false, joinDefcon2: false, joinPauseInvites: false },
    },
    {
        id: "balanced",
        label: "Balanced guard",
        summary: "10 joins in 30s · pause invites",
        values: {
            enabled: true,
            mode: "enforce",
            joinEnabled: true,
            joinThreshold: "10",
            joinWindowSeconds: "30",
            joinDefcon2: false,
            joinPauseInvites: true,
        },
    },
    {
        id: "strict",
        label: "Strict defense",
        summary: "5 joins in 30s · DEFCON 2 and pause invites",
        values: {
            enabled: true,
            mode: "enforce",
            joinEnabled: true,
            joinThreshold: "5",
            joinWindowSeconds: "30",
            joinDefcon2: true,
            joinPauseInvites: true,
        },
    },
]
const ALT_GUARD_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "light",
        label: "Light touch",
        summary: "12h age · log suspicious accounts",
        values: {
            altGuardEnabled: true,
            altMinAccountAgeHours: "12",
            altRequireAvatar: false,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            altAction: "log",
        },
    },
    {
        id: "balanced",
        label: "Balanced guard",
        summary: "24h age · log suspicious accounts",
        values: {
            altGuardEnabled: true,
            altMinAccountAgeHours: "24",
            altRequireAvatar: false,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            altAction: "log",
        },
    },
    {
        id: "strict",
        label: "Strict defense",
        summary: "72h age · avatar required · 1h quarantine",
        values: {
            altGuardEnabled: true,
            altMinAccountAgeHours: "72",
            altRequireAvatar: true,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            altAction: "quarantine",
            altQuarantineSeconds: "3600",
        },
    },
]
const PROBATION_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "light",
        label: "Light touch",
        summary: "10m · block invites · delete",
        values: {
            probationEnabled: true,
            probationMinutes: "10",
            probationBlockLinks: false,
            probationBlockInvites: true,
            probationBlockAttachments: false,
            probationBlockForwards: false,
            probationAction: "delete",
        },
    },
    {
        id: "balanced",
        label: "Balanced guard",
        summary: "15m · block links and invites · delete",
        values: {
            probationEnabled: true,
            probationMinutes: "15",
            probationBlockLinks: true,
            probationBlockInvites: true,
            probationBlockAttachments: false,
            probationBlockForwards: false,
            probationAction: "delete",
        },
    },
    {
        id: "strict",
        label: "Strict defense",
        summary: "30m · block all · 10m timeout",
        values: {
            probationEnabled: true,
            probationMinutes: "30",
            probationBlockLinks: true,
            probationBlockInvites: true,
            probationBlockAttachments: true,
            probationBlockForwards: true,
            probationAction: "timeout",
            probationDurationSeconds: "600",
        },
    },
]

const staffScopes: StaffClass[] = ["moderation", "cases", "automod", "security", "appeals"]
const flags = ["manualModerationEnabled", "appealsEnabled"] as const
const flagLabels = { manualModerationEnabled: "Manual moderation enabled", appealsEnabled: "Appeals enabled" }
// Mentions and links over time add up a member's messages in the window. Deceptive links protect a built-in list of domains and the rule's patterns.
// Cross-channel burst, attachments and coordinated raid wave catch multi-channel spam, dangerous file extensions and synchronized raids
const ruleTypes: Record<AutomodRule["type"], string> = {
    spam: "Spam",
    repeat: "Repeat",
    mentions: "Mentions in one message",
    "mention-rate": "Mentions over time",
    "link-rate": "Links over time",
    words: "Words",
    domains: "Domains",
    invites: "Invites",
    "deceptive-links": "Deceptive links",
    "channel-burst": "Cross-channel burst",
    attachments: "Attachments",
    "raid-wave": "Coordinated raid wave",
}
const ruleTypeDescriptions: Partial<Record<AutomodRule["type"], string>> = {
    "channel-burst":
        "Flags one member posting across at least the threshold number of distinct channels within the window",
    attachments:
        "Checks attachment filenames without downloading files. Block mode blocks built-in dangerous extensions plus any listed extensions, and allow mode allows only listed extensions",
    "raid-wave": "Flags several accounts posting the same message or file together within the window",
}
/** Only the settings the user edited relative to base, so untouched remote changes are never reverted or falsely sent as staff changes */
function changedSettings(
    patch: Partial<ModerationSettings>,
    base: Partial<ModerationSettings>,
    allowedKeys?: ReadonlySet<string>,
): Partial<ModerationSettings> {
    // Stored settings may list the staff scopes in another order, which is not a change
    const canonical = (value: unknown) =>
        JSON.stringify(value, (_, nested) =>
            nested && typeof nested === "object" && !Array.isArray(nested)
                ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)))
                : nested,
        )
    const changed = Object.fromEntries(
        Object.entries(patch).filter(
            ([key, value]) =>
                (!allowedKeys || allowedKeys.has(key)) &&
                canonical(value) !== canonical(base[key as keyof ModerationSettings]),
        ),
    )
    if (!Object.keys(changed).length) throw new FormInputError("These values match the current settings")
    return changed
}
function parseModerationStaff(values: FormValues): Partial<ModerationSettings> {
    return {
        manualModerationEnabled: Boolean(values.manualModerationEnabled),
        appealsEnabled: Boolean(values.appealsEnabled),
        staffRoleIds: Object.fromEntries(
            staffScopes.map((scope) => [
                scope,
                idsValue(values[`staff:${scope}`], SERVER_ROLES, `${scope} staff roles`),
            ]),
        ) as ModerationSettings["staffRoleIds"],
        caseRetentionDays:
            values.keepCases === "days" ? numberValue(values.caseRetentionDays, 1, 3650, "days to keep cases") : null,
    }
}
function parseWarningLimit(values: FormValues): Partial<ModerationSettings> {
    return {
        warningPenaltyEnabled: Boolean(values.enabled),
        warningPenaltyCount: numberValue(values.count, 2, 20, "warnings before a timeout"),
        warningPenaltyDays: numberValue(values.days, 1, 365, "days warnings count"),
        warningPenaltySeconds: numberValue(values.seconds, 1, 31536000, "timeout seconds"),
    }
}
function parseAutomodPolicy(values: FormValues): Partial<ModerationSettings> {
    return {
        automodEnabled: Boolean(values.enabled),
        automodMode: values.mode as "dry-run" | "enforce",
        automodBotMessagesEnabled: Boolean(values.bots),
    }
}
function parseSecurityPolicy(values: FormValues): Partial<ModerationSettings> {
    return {
        securityEnabled: Boolean(values.enabled),
        securityMode: values.mode as "dry-run" | "enforce",
        joinEnabled: Boolean(values.joinEnabled),
        joinThreshold: numberValue(values.joinThreshold, 2, 100, "join threshold"),
        joinWindowSeconds: numberValue(values.joinWindowSeconds, 1, 300, "join window"),
        joinDefcon2: Boolean(values.joinDefcon2),
        joinPauseInvites: Boolean(values.joinPauseInvites),
        honeypotEnabled: Boolean(values.honeypotEnabled),
        honeypotChannelIds: idsValue(values.honeypotChannelIds, STRUCTURE_CHANNELS, "honeypot channels"),
        watchlistEnabled: Boolean(values.watchlistEnabled),
    }
}
function parseAltGuard(values: FormValues): Partial<ModerationSettings> {
    return {
        altGuardEnabled: Boolean(values.altGuardEnabled),
        altMinAccountAgeHours: numberValue(values.altMinAccountAgeHours, 0, 8760, "minimum account age in hours"),
        altRequireAvatar: Boolean(values.altRequireAvatar),
        altFlagSpammer: Boolean(values.altFlagSpammer),
        altBanEvaderNames: Boolean(values.altBanEvaderNames),
        altSuspiciousNames: Boolean(values.altSuspiciousNames),
        altAction: values.altAction as AltGuardAction,
        altQuarantineSeconds: numberValue(values.altQuarantineSeconds, 60, 604800, "quarantine or jail duration"),
    }
}
function parseProbation(values: FormValues): Partial<ModerationSettings> {
    return {
        probationEnabled: Boolean(values.probationEnabled),
        probationMinutes: numberValue(values.probationMinutes, 1, 10080, "probation window in minutes"),
        probationBlockLinks: Boolean(values.probationBlockLinks),
        probationBlockInvites: Boolean(values.probationBlockInvites),
        probationBlockAttachments: Boolean(values.probationBlockAttachments),
        probationBlockForwards: Boolean(values.probationBlockForwards),
        probationAction: values.probationAction as ProbationAction,
        probationDurationSeconds: numberValue(values.probationDurationSeconds, 60, 86400, "probation timeout duration"),
        probationExemptRoleIds: idsValue(values.probationExemptRoleIds, SERVER_ROLES, "probation exempt roles"),
    }
}
function pickBase(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.keys(patch).map((key) => [key, base[key]]))
}
function dirtyPatchKeys(dirtyKeys: ReadonlySet<string>, map: Record<string, string>): Set<string> {
    const allowed = new Set<string>()
    for (const key of dirtyKeys) {
        if (key.startsWith("staff:")) allowed.add("staffRoleIds")
        else if (map[key]) allowed.add(map[key]!)
        else allowed.add(key)
    }
    return allowed
}
function ruleValues(rule?: AutomodRule): FormValues {
    return {
        name: rule?.name ?? "",
        type: rule?.type ?? "spam",
        enabled: rule?.enabled ?? true,
        priority: String(rule?.priority ?? 0),
        action: rule?.action ?? "log",
        threshold: String(rule?.threshold ?? 5),
        windowSeconds: String(rule?.windowSeconds ?? 10),
        durationSeconds: String(rule?.durationSeconds ?? 60),
        patterns: JSON.stringify(rule?.patterns ?? []),
        domainMode: rule?.domainMode ?? "block",
        channelIds: JSON.stringify(rule?.channelIds ?? []),
        exemptChannelIds: JSON.stringify(rule?.exemptChannelIds ?? []),
        exemptRoleIds: JSON.stringify(rule?.exemptRoleIds ?? []),
    }
}
function ruleValue(values: FormValues): AutomodRule {
    const type = values.type as AutomodRule["type"]
    const thresholdMin = type === "channel-burst" || type === "raid-wave" ? 2 : 1
    const domainMode = values.domainMode as AutomodRule["domainMode"]
    const rawPatterns = stringsValue(values.patterns, 1000, 200, "patterns")
    if (type === "attachments") {
        if (domainMode === "allow" && rawPatterns.length === 0)
            throw new FormInputError("Add at least one file extension when allowing only listed extensions")
        const invalid = rawPatterns.find((pattern) => !isValidAttachmentExtension(pattern))
        if (invalid)
            throw new FormInputError(
                `Enter valid file extensions such as exe, scr, bat, js, ps1 or zip (invalid: ${invalid})`,
            )
    }
    const patterns = type === "attachments" ? rawPatterns.map(normalizeAttachmentExtension) : rawPatterns
    return {
        name: nameValue(values.name, "rule name"),
        type,
        enabled: Boolean(values.enabled),
        priority: numberValue(values.priority, -100, 100, "priority"),
        action: values.action as AutomodRule["action"],
        threshold: numberValue(values.threshold, thresholdMin, 100, "threshold"),
        windowSeconds: numberValue(values.windowSeconds, 1, 300, "window seconds"),
        durationSeconds: numberValue(values.durationSeconds, 1, 31536000, "timeout seconds"),
        patterns,
        domainMode,
        channelIds: idsValue(values.channelIds, STRUCTURE_CHANNELS, "rule channels"),
        exemptChannelIds: idsValue(values.exemptChannelIds, STRUCTURE_CHANNELS, "exempt channels"),
        exemptRoleIds: idsValue(values.exemptRoleIds, SERVER_ROLES, "exempt roles"),
    }
}
export function SafetySettings(props: ConfigSectionProps<"moderation">) {
    const { remote, queue, connected } = props,
        { data, configRevision: revision, jobs } = remote,
        { settings, privateDataRoleId, rules, watchlist } = data
    // The server owner alone chooses who may view private cases, and the bot rechecks ownership before it applies the change
    const owner = props.catalog?.ownerId !== undefined && props.catalog.ownerId === props.userId
    const common = { queue, connected, jobs },
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        channels = publicationChannels(props.catalog),
        roles = selectableRoles(props.catalog)
    const limit = warningLimit(settings),
        altGuard = altGuardSettings(settings),
        probation = probationSettings(settings)
    const activeModerationChannel = settings.logChannelId
        ? channels.find((channel) => channel.id === settings.logChannelId)?.name
            ? `#${channels.find((channel) => channel.id === settings.logChannelId)!.name}`
            : `Channel ${settings.logChannelId}`
        : "Not configured"
    const settingValues: FormValues = {
        manualModerationEnabled: settings.manualModerationEnabled,
        appealsEnabled: settings.appealsEnabled,
        keepCases: settings.caseRetentionDays ? "days" : "keep",
        caseRetentionDays: String(settings.caseRetentionDays ?? 180),
        ...Object.fromEntries(
            staffScopes.map((scope) => [`staff:${scope}`, JSON.stringify(settings.staffRoleIds[scope])]),
        ),
    }
    return (
        <PolicyForms
            searchable
            summary={
                <>
                    <h2>Current protections</h2>
                    <p>
                        <strong>DEFCON {settings.defcon}</strong> ·{" "}
                        {settings.defcon === 1
                            ? "Emergency, normal commands and deliveries paused"
                            : settings.defcon === 2
                              ? "Restricted"
                              : "Normal"}
                    </p>
                    <p className="muted">
                        Automod · {settings.automodEnabled ? settings.automodMode : "off"} · Security ·{" "}
                        {settings.securityEnabled ? settings.securityMode : "off"}
                    </p>
                </>
            }
        >
            <PolicyGroup
                title={`Staff and cases · Moderation ${settings.manualModerationEnabled ? "on" : "off"} · Appeals ${settings.appealsEnabled ? "on" : "off"}`}
            >
                <ConfigForm<"moderation">
                    {...common}
                    title="Moderation and staff"
                    description="Configure moderation, appeals, staff roles and case retention"
                    snapshot={{
                        revision,
                        values: settingValues,
                        ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseModerationStaff(values),
                            parseModerationStaff(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {
                                keepCases: "caseRetentionDays",
                                caseRetentionDays: "caseRetentionDays",
                            }),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseModerationStaff(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            {flags.map((key) => (
                                <label key={key}>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values[key])}
                                        disabled={disabled}
                                        onChange={(event) => edit(key, event.target.checked)}
                                    />
                                    {flagLabels[key]}
                                </label>
                            ))}
                            <div className="field-help field-help-inline">
                                <span>Moderation log channel: {activeModerationChannel}</span>
                                {props.openSection ? (
                                    <button
                                        type="button"
                                        className="secondary"
                                        onClick={() => props.openSection?.("logs")}
                                    >
                                        Configure in Channel logs
                                    </button>
                                ) : null}
                            </div>
                            <span className="field-help">
                                Changing staff roles needs a current Owner or Administrator
                            </span>
                            <div className="staff-roles-grid">
                                {staffScopes.map((scope) => (
                                    <SearchPicker
                                        {...picks}
                                        key={scope}
                                        label={`${scope[0]!.toUpperCase()}${scope.slice(1)} staff roles`}
                                        options={roles}
                                        value={JSON.parse(String(values[`staff:${scope}`])) as string[]}
                                        multiple
                                        disabled={disabled}
                                        onChange={(ids) => edit(`staff:${scope}`, JSON.stringify(ids))}
                                    />
                                ))}
                            </div>
                            <ChoiceField
                                label="Keep cases"
                                value={String(values.keepCases)}
                                onChange={(value) => edit("keepCases", value)}
                                disabled={disabled}
                                options={[
                                    { value: "keep", label: "Until erased" },
                                    { value: "days", label: "For a number of days" },
                                ]}
                            />
                            <DisclosureCollapse open={values.keepCases === "days"}>
                                <NumberField
                                    label="Days to keep cases"
                                    value={String(values.caseRetentionDays)}
                                    onChange={(value) => edit("caseRetentionDays", value)}
                                    disabled={disabled}
                                    min={1}
                                    max={3650}
                                />
                            </DisclosureCollapse>
                        </>
                    )}
                />
                <ConfigForm<"moderation">
                    {...common}
                    title="Warning limit"
                    description="Time out a member automatically after repeated warnings within a number of days. The member then starts again from zero"
                    snapshot={{
                        revision,
                        values: {
                            enabled: limit.warningPenaltyEnabled,
                            count: String(limit.warningPenaltyCount),
                            days: String(limit.warningPenaltyDays),
                            seconds: String(limit.warningPenaltySeconds),
                        },
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseWarningLimit(values),
                            parseWarningLimit(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {
                                enabled: "warningPenaltyEnabled",
                                count: "warningPenaltyCount",
                                days: "warningPenaltyDays",
                                seconds: "warningPenaltySeconds",
                            }),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseWarningLimit(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetsBar
                                presets={WARNING_LIMIT_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.enabled)}
                                    disabled={disabled}
                                    onChange={(event) => edit("enabled", event.target.checked)}
                                />
                                Warning limit enabled
                            </label>
                            <NumberField
                                label="Warnings before a timeout"
                                value={String(values.count)}
                                onChange={(value) => edit("count", value)}
                                disabled={disabled}
                                min={2}
                                max={20}
                            />
                            <NumberField
                                label="Days warnings count"
                                value={String(values.days)}
                                onChange={(value) => edit("days", value)}
                                disabled={disabled}
                                min={1}
                                max={365}
                            />
                            <NumberField
                                label="Timeout (seconds)"
                                value={String(values.seconds)}
                                onChange={(value) => edit("seconds", value)}
                                disabled={disabled}
                                min={1}
                                max={31536000}
                            />
                            {settings.automodMode !== "enforce" && (
                                <p className="field-help">
                                    Automod mode is dry run, so reaching the limit is only logged until the mode is
                                    Enforce
                                </p>
                            )}
                        </>
                    )}
                />
                <ConfigForm<"moderation">
                    {...common}
                    connected={connected && owner}
                    title="Private data role"
                    description={`Members with this role and the server owner can view private cases, appeals and member history on this website. Administrators also need the role. ${owner ? "Leave it empty so only you can view them" : "Only the server owner can change it"}`}
                    snapshot={{ revision, values: { roleId: privateDataRoleId ?? "" } }}
                    operation={(values) => ({
                        type: "private-role",
                        roleId: values.roleId ? idValue(values.roleId, "private data role") : null,
                    })}
                    fields={(values, edit, disabled) => (
                        <SearchPicker
                            {...picks}
                            label="Private data role"
                            options={roles}
                            value={values.roleId ? [String(values.roleId)] : []}
                            disabled={disabled}
                            onChange={(ids) => edit("roleId", ids[0] ?? "")}
                        />
                    )}
                />
            </PolicyGroup>
            <PolicyGroup
                title={`Automod · ${rules.filter((rule) => rule.enabled && !props.removedDefinitions?.includes(`rule:${rule.name}`)).length} enabled rules loaded`}
            >
                <ConfigForm<"moderation">
                    {...common}
                    title="Automod policy"
                    description="Choose dry run or enforce before adding rules"
                    snapshot={{
                        revision,
                        values: {
                            enabled: settings.automodEnabled,
                            mode: settings.automodMode,
                            bots: settings.automodBotMessagesEnabled,
                        },
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseAutomodPolicy(values),
                            parseAutomodPolicy(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {
                                enabled: "automodEnabled",
                                mode: "automodMode",
                                bots: "automodBotMessagesEnabled",
                            }),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseAutomodPolicy(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetsBar
                                presets={AUTOMOD_POLICY_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.enabled)}
                                    disabled={disabled}
                                    onChange={(event) => edit("enabled", event.target.checked)}
                                />
                                Automod enabled
                            </label>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.bots)}
                                    disabled={disabled}
                                    onChange={(event) => edit("bots", event.target.checked)}
                                />
                                Check webhook and other bots' messages
                            </label>
                            <p className="muted">
                                NeonFlux never checks its own messages. On these messages a warning only logs and a
                                timeout deletes the message
                            </p>
                            <ChoiceField
                                label="Automod mode"
                                value={String(values.mode)}
                                onChange={(value) => edit("mode", value)}
                                disabled={disabled}
                                options={[
                                    { value: "dry-run", label: "Dry run" },
                                    { value: "enforce", label: "Enforce" },
                                ]}
                            />
                        </>
                    )}
                />
                <section className="panel">
                    <h2>Automod rules</h2>
                    <p className="muted">
                        Each rule keeps its type and name. Create a new rule to use a different type
                    </p>
                </section>
                {rules.map((rule) => {
                    const { missing, card } = rowCard(common, props.removedDefinitions, `rule:${rule.name}`)
                    return (
                        <details key={rule.name}>
                            <summary>
                                {rule.name}: {rule.enabled ? "Enabled" : "Disabled"} {rule.type} rule
                            </summary>
                            <div className="role-section">
                                {missing && (
                                    <p className="notice" role="status">
                                        Not in loaded pages. This draft is kept for copying. Load remaining pages to
                                        check whether it moved
                                    </p>
                                )}
                                <ConfigForm<"moderation">
                                    {...card}
                                    title={`Rule: ${rule.name}`}
                                    description="Edit the rule's limits, patterns, action and exemptions"
                                    snapshot={{ revision, values: ruleValues(rule) }}
                                    operation={(values, meta) => {
                                        const { name, type, ...all } = ruleValue(values)
                                        const patch = meta.dirtyKeys.size
                                            ? Object.fromEntries(
                                                  Object.entries(all).filter(([key]) => meta.dirtyKeys.has(key)),
                                              )
                                            : all
                                        return { type: "rule-update", name, patch }
                                    }}
                                    expectedBase={(meta, op) => {
                                        if (op.type !== "rule-update") return undefined
                                        const { name: _name, type: _type, ...baseRule } = ruleValue(meta.baseValues)
                                        return pickBase(baseRule as Record<string, unknown>, op.patch)
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <RuleFields
                                            values={values}
                                            edit={edit}
                                            disabled={disabled}
                                            existing
                                            props={props}
                                        />
                                    )}
                                />
                                <ConfigForm<"moderation">
                                    {...card}
                                    title={`Delete rule: ${rule.name}`}
                                    description="Delete this rule"
                                    submitUnchanged
                                    snapshot={{ revision, values: {}, context: rule }}
                                    operation={() => ({ type: "rule-delete", name: rule.name })}
                                    submitLabel="Delete rule"
                                    fields={() => null}
                                />
                            </div>
                        </details>
                    )
                })}
                <ConfigForm<"moderation">
                    {...common}
                    title="Create automod rule"
                    description="Create an automod rule"
                    snapshot={{ revision, values: ruleValues() }}
                    submitLabel="Create rule"
                    operation={(values) => ({ type: "rule-create", rule: ruleValue(values) })}
                    fields={(values, edit, disabled) => (
                        <RuleFields values={values} edit={edit} disabled={disabled} props={props} />
                    )}
                />
                {remote.nextCursors?.rules && (
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={props.loadingPage}
                            onClick={() => props.loadPage?.("rules", remote.nextCursors!.rules!)}
                        >
                            Load more rules
                        </button>
                    </div>
                )}
            </PolicyGroup>
            <PolicyGroup
                title={`Join protection · ${[settings.joinEnabled && "Join bursts", altGuard.altGuardEnabled && "Alt-account guard", probation.probationEnabled && "Probation", settings.honeypotEnabled && "Honeypots"].filter(Boolean).join(" · ") || "No guards selected"}`}
            >
                <ConfigForm<"moderation">
                    {...common}
                    title="Security policy"
                    description="Configure join bursts, honeypots and the user watchlist"
                    snapshot={{
                        revision,
                        values: {
                            enabled: settings.securityEnabled,
                            mode: settings.securityMode,
                            joinEnabled: settings.joinEnabled,
                            joinThreshold: String(settings.joinThreshold),
                            joinWindowSeconds: String(settings.joinWindowSeconds),
                            joinDefcon2: settings.joinDefcon2,
                            joinPauseInvites: altGuard.joinPauseInvites,
                            honeypotEnabled: settings.honeypotEnabled,
                            honeypotChannelIds: JSON.stringify(settings.honeypotChannelIds),
                            watchlistEnabled: settings.watchlistEnabled,
                        },
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseSecurityPolicy(values),
                            parseSecurityPolicy(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {
                                enabled: "securityEnabled",
                                mode: "securityMode",
                            }),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseSecurityPolicy(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetsBar
                                presets={SECURITY_POLICY_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            {[
                                ["enabled", "Security enabled"],
                                ["joinEnabled", "Join burst detection enabled"],
                                ["joinDefcon2", "Raise DEFCON to level 2 on a join burst"],
                                ["joinPauseInvites", "Pause server invites automatically during join bursts"],
                                ["honeypotEnabled", "Honeypots enabled"],
                                ["watchlistEnabled", "Watchlist enabled"],
                            ].map(([key, label]) => (
                                <label key={key}>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values[key!])}
                                        disabled={disabled}
                                        onChange={(event) => edit(key!, event.target.checked)}
                                    />
                                    {label}
                                </label>
                            ))}
                            <p className="field-help">
                                Pausing server invites automatically during join bursts requires the Manage Server
                                permission
                            </p>
                            <ChoiceField
                                label="Security mode"
                                value={String(values.mode)}
                                onChange={(value) => edit("mode", value)}
                                disabled={disabled}
                                options={[
                                    { value: "dry-run", label: "Dry run" },
                                    { value: "enforce", label: "Enforce" },
                                ]}
                            />
                            <NumberField
                                label="Join burst threshold"
                                value={String(values.joinThreshold)}
                                onChange={(value) => edit("joinThreshold", value)}
                                disabled={disabled}
                                min={2}
                                max={100}
                            />
                            <NumberField
                                label="Join burst window (seconds)"
                                value={String(values.joinWindowSeconds)}
                                onChange={(value) => edit("joinWindowSeconds", value)}
                                disabled={disabled}
                                min={1}
                                max={300}
                            />
                            <SearchPicker
                                {...picks}
                                label="Honeypot channels"
                                options={messageChannels(props.catalog)}
                                multiple
                                value={JSON.parse(String(values.honeypotChannelIds)) as string[]}
                                disabled={disabled}
                                onChange={(ids) => edit("honeypotChannelIds", JSON.stringify(ids))}
                            />
                        </>
                    )}
                />
                <ConfigForm<"moderation">
                    {...common}
                    title="Alt-account guard"
                    description="Flag suspicious new accounts by age, missing avatar, spam flags, or names matching recent bans"
                    snapshot={{
                        revision,
                        values: {
                            altGuardEnabled: altGuard.altGuardEnabled,
                            altMinAccountAgeHours: String(altGuard.altMinAccountAgeHours),
                            altRequireAvatar: altGuard.altRequireAvatar,
                            altFlagSpammer: altGuard.altFlagSpammer,
                            altBanEvaderNames: altGuard.altBanEvaderNames,
                            altSuspiciousNames: altGuard.altSuspiciousNames,
                            altAction: altGuard.altAction,
                            altQuarantineSeconds: String(altGuard.altQuarantineSeconds),
                        },
                        ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseAltGuard(values),
                            parseAltGuard(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {}),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseAltGuard(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetsBar
                                presets={ALT_GUARD_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            {[
                                ["altGuardEnabled", "Alt-account guard enabled"],
                                ["altRequireAvatar", "Flag accounts without a custom avatar"],
                                ["altFlagSpammer", "Flag accounts with the Fluxer spammer flag"],
                                ["altBanEvaderNames", "Flag names resembling recently banned or jailed accounts"],
                                ["altSuspiciousNames", "Flag suspicious, hidden-character or lure handles"],
                            ].map(([key, label]) => (
                                <label key={key}>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values[key!])}
                                        disabled={disabled}
                                        onChange={(event) => edit(key!, event.target.checked)}
                                    />
                                    {label}
                                </label>
                            ))}
                            <NumberField
                                label="Minimum account age (hours)"
                                value={String(values.altMinAccountAgeHours)}
                                onChange={(value) => edit("altMinAccountAgeHours", value)}
                                disabled={disabled}
                                min={0}
                                max={8760}
                            />
                            <p className="field-help">Set to 0 to skip account age screening</p>
                            <ChoiceField
                                label="Alt-account action"
                                value={String(values.altAction)}
                                onChange={(value) => edit("altAction", value)}
                                disabled={disabled}
                                options={[
                                    { value: "log", label: "Log only" },
                                    { value: "quarantine", label: "Quarantine (timeout)" },
                                    { value: "jail", label: "Jail" },
                                ]}
                            />
                            <NumberField
                                label="Quarantine or jail duration (seconds)"
                                value={String(values.altQuarantineSeconds)}
                                onChange={(value) => edit("altQuarantineSeconds", value)}
                                disabled={disabled}
                                min={60}
                                max={604800}
                            />
                            {(!settings.securityEnabled || settings.securityMode !== "enforce") && (
                                <p className="field-help">
                                    Security must be enabled in Enforce mode before quarantine or jail actions apply
                                    automatically
                                </p>
                            )}
                        </>
                    )}
                />
                <ConfigForm<"moderation">
                    {...common}
                    title="New-member probation"
                    description="Restrict links, invites, attachments and forwarded messages right after a member joins. Starts off"
                    snapshot={{
                        revision,
                        values: {
                            probationEnabled: probation.probationEnabled,
                            probationMinutes: String(probation.probationMinutes),
                            probationBlockLinks: probation.probationBlockLinks,
                            probationBlockInvites: probation.probationBlockInvites,
                            probationBlockAttachments: probation.probationBlockAttachments,
                            probationBlockForwards: probation.probationBlockForwards,
                            probationAction: probation.probationAction,
                            probationDurationSeconds: String(probation.probationDurationSeconds),
                            probationExemptRoleIds: JSON.stringify(probation.probationExemptRoleIds),
                        },
                        ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings(
                            parseProbation(values),
                            parseProbation(meta.baseValues),
                            dirtyPatchKeys(meta.dirtyKeys, {}),
                        ),
                    })}
                    expectedBase={(meta, op) =>
                        op.type === "settings"
                            ? pickBase(parseProbation(meta.baseValues) as Record<string, unknown>, op.patch)
                            : undefined
                    }
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetsBar
                                presets={PROBATION_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            {[
                                ["probationEnabled", "New-member probation enabled"],
                                ["probationBlockLinks", "Block links"],
                                ["probationBlockInvites", "Block server invites"],
                                ["probationBlockAttachments", "Block attachments"],
                                ["probationBlockForwards", "Block forwarded messages"],
                            ].map(([key, label]) => (
                                <label key={key}>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values[key!])}
                                        disabled={disabled}
                                        onChange={(event) => edit(key!, event.target.checked)}
                                    />
                                    {label}
                                </label>
                            ))}
                            <NumberField
                                label="Probation window (minutes)"
                                value={String(values.probationMinutes)}
                                onChange={(value) => edit("probationMinutes", value)}
                                disabled={disabled}
                                min={1}
                                max={10080}
                            />
                            <ChoiceField
                                label="Probation action"
                                value={String(values.probationAction)}
                                onChange={(value) => edit("probationAction", value)}
                                disabled={disabled}
                                options={[
                                    { value: "log", label: "Log only" },
                                    { value: "delete", label: "Delete message" },
                                    { value: "timeout", label: "Delete and time out" },
                                ]}
                            />
                            <NumberField
                                label="Probation timeout (seconds)"
                                value={String(values.probationDurationSeconds)}
                                onChange={(value) => edit("probationDurationSeconds", value)}
                                disabled={disabled}
                                min={60}
                                max={86400}
                            />
                            <SearchPicker
                                {...picks}
                                label="Probation exempt roles"
                                options={roles}
                                multiple
                                value={JSON.parse(String(values.probationExemptRoleIds)) as string[]}
                                disabled={disabled}
                                onChange={(ids) => edit("probationExemptRoleIds", JSON.stringify(ids))}
                            />
                            {(!settings.securityEnabled || settings.securityMode !== "enforce") && (
                                <p className="field-help">
                                    Security must be enabled in Enforce mode before probation deletes messages or times
                                    members out
                                </p>
                            )}
                        </>
                    )}
                />
            </PolicyGroup>
            <PolicyGroup
                title={`Incident response · DEFCON ${settings.defcon} · Watchlist ${settings.watchlistEnabled ? "on" : "off"}`}
            >
                <ConfigForm<"moderation">
                    {...common}
                    title="DEFCON"
                    description="Set the server security level (Owner or Admin only). Level 1 pauses normal commands and deliveries"
                    snapshot={{ revision, values: { defcon: String(settings.defcon) } }}
                    operation={(values) => ({
                        type: "settings",
                        patch: { defcon: numberValue(values.defcon, 1, 3, "DEFCON level") as 1 | 2 | 3 },
                    })}
                    fields={(values, edit, disabled) => (
                        <ChoiceField
                            label="DEFCON level"
                            value={String(values.defcon)}
                            onChange={(value) => edit("defcon", value)}
                            disabled={disabled}
                            options={[
                                { value: "3", label: "3: Normal" },
                                { value: "2", label: "2: Restricted" },
                                { value: "1", label: "1: Emergency" },
                            ]}
                        />
                    )}
                />
                <section className="panel">
                    <h2>User watchlist</h2>
                    <p className="muted">Watch specific user IDs, even before they join</p>
                </section>
                {watchlist.map((entry) => {
                    const { missing, card } = rowCard(common, props.removedDefinitions, `watchlist:${entry.userId}`)
                    return (
                        <details key={entry.userId}>
                            <summary>User {entry.userId}</summary>
                            <div className="role-section">
                                {missing && (
                                    <p className="notice" role="status">
                                        Not in loaded pages. This draft is kept for copying. Load remaining pages to
                                        check whether it moved
                                    </p>
                                )}
                                <ConfigForm<"moderation">
                                    {...card}
                                    title={`Watchlist user: ${entry.userId}`}
                                    description="Update the note for this user"
                                    snapshot={{ revision, values: { reason: entry.reason } }}
                                    operation={(values) => ({
                                        type: "watchlist-add",
                                        userId: entry.userId,
                                        reason: String(values.reason),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <label>
                                            Watchlist reason
                                            <textarea
                                                required
                                                maxLength={512}
                                                value={String(values.reason)}
                                                disabled={disabled}
                                                onChange={(event) => edit("reason", event.target.value)}
                                            />
                                        </label>
                                    )}
                                />
                                <ConfigForm<"moderation">
                                    {...card}
                                    title={`Remove watchlist user: ${entry.userId}`}
                                    description="Remove from watchlist"
                                    submitUnchanged
                                    snapshot={{ revision, values: {}, context: entry }}
                                    submitLabel="Remove watchlist entry"
                                    operation={() => ({ type: "watchlist-remove", userId: entry.userId })}
                                    fields={() => null}
                                />
                            </div>
                        </details>
                    )
                })}
                <ConfigForm<"moderation">
                    {...common}
                    title="Add watchlist user"
                    description="Enter a user ID and note"
                    snapshot={{ revision, values: { userId: "", reason: "" } }}
                    submitLabel="Add watchlist entry"
                    operation={(values) => ({
                        type: "watchlist-add",
                        userId: idValue(values.userId, "watchlist user ID"),
                        reason: String(values.reason),
                    })}
                    fields={(values, edit, disabled) => (
                        <>
                            <label>
                                Watchlist user ID
                                <input
                                    required
                                    inputMode="numeric"
                                    maxLength={19}
                                    value={String(values.userId)}
                                    disabled={disabled}
                                    onChange={(event) => edit("userId", event.target.value)}
                                />
                            </label>
                            <label>
                                Watchlist reason
                                <textarea
                                    required
                                    maxLength={512}
                                    value={String(values.reason)}
                                    disabled={disabled}
                                    onChange={(event) => edit("reason", event.target.value)}
                                />
                            </label>
                        </>
                    )}
                />
                {remote.nextCursors?.watchlist && (
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={props.loadingPage}
                            onClick={() => props.loadPage?.("watchlist", remote.nextCursors!.watchlist!)}
                        >
                            Load more watchlist users
                        </button>
                    </div>
                )}
            </PolicyGroup>
        </PolicyForms>
    )
}
// An invalid value still needs a visible field if the rule type or action changes.
function validNumber(value: FormValues[string] | undefined, min: number, max: number) {
    return typeof value === "string" && /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max
}
function RuleFields({
    values,
    edit,
    disabled,
    existing,
    props,
}: {
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    existing?: boolean
    props: ConfigSectionProps<"moderation">
}) {
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        channels = messageChannels(props.catalog),
        roles = selectableRoles(props.catalog),
        ruleType = values.type as AutomodRule["type"],
        ruleDescription = ruleTypeDescriptions[ruleType],
        usesThreshold = [
            "spam",
            "repeat",
            "channel-burst",
            "raid-wave",
            "mentions",
            "mention-rate",
            "link-rate",
        ].includes(ruleType),
        thresholdMin = ruleType === "channel-burst" || ruleType === "raid-wave" ? 2 : 1
    return (
        <>
            {!existing && (
                <>
                    <label>
                        Rule name
                        <input
                            required
                            maxLength={32}
                            value={String(values.name)}
                            disabled={disabled}
                            onChange={(event) => edit("name", event.target.value)}
                        />
                    </label>
                    <ChoiceField
                        label="Rule type"
                        value={String(values.type)}
                        onChange={(value) => edit("type", value)}
                        disabled={disabled}
                        options={Object.entries(ruleTypes).map(([value, label]) => ({ value, label }))}
                    />
                </>
            )}
            {ruleDescription && <p className="field-help">{ruleDescription}</p>}
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.enabled)}
                    disabled={disabled}
                    onChange={(event) => edit("enabled", event.target.checked)}
                />
                Rule enabled
            </label>
            <ChoiceField
                label="Rule action"
                value={String(values.action)}
                onChange={(value) => edit("action", value)}
                disabled={disabled}
                options={["log", "delete", "warn", "timeout"].map((value) => ({
                    value,
                    label: value[0]!.toUpperCase() + value.slice(1),
                }))}
            />
            <NumberField
                label="Rule priority"
                value={String(values.priority)}
                onChange={(value) => edit("priority", value)}
                disabled={disabled}
                min={-100}
                max={100}
            />
            {(usesThreshold || !validNumber(values.threshold, thresholdMin, 100)) && (
                <NumberField
                    label="Rule threshold"
                    value={String(values.threshold)}
                    onChange={(value) => edit("threshold", value)}
                    disabled={disabled}
                    min={thresholdMin}
                    max={100}
                />
            )}
            {ruleType === "channel-burst" && (
                <p className="field-help">
                    Minimum distinct channels one member must post in within the window (at least 2)
                </p>
            )}
            {ruleType === "raid-wave" && (
                <p className="field-help">
                    Minimum accounts posting the same message or file within the window (at least 2)
                </p>
            )}
            {((usesThreshold && ruleType !== "mentions") || !validNumber(values.windowSeconds, 1, 300)) && (
                <NumberField
                    label="Rule window (seconds)"
                    value={String(values.windowSeconds)}
                    onChange={(value) => edit("windowSeconds", value)}
                    disabled={disabled}
                    min={1}
                    max={300}
                />
            )}
            {(values.action === "timeout" || !validNumber(values.durationSeconds, 1, 31536000)) && (
                <NumberField
                    label="Rule timeout (seconds)"
                    value={String(values.durationSeconds)}
                    onChange={(value) => edit("durationSeconds", value)}
                    disabled={disabled}
                    min={1}
                    max={31536000}
                />
            )}
            {(!usesThreshold || values.patterns !== "[]") && (
                <StringList
                    label="Rule patterns"
                    value={String(values.patterns)}
                    onChange={(value) => edit("patterns", value)}
                    disabled={disabled}
                    max={1000}
                    maxLength={200}
                    paste
                    placeholder={ruleType === "attachments" ? "exe, scr, bat, js, ps1, zip" : undefined}
                />
            )}
            {ruleType === "words" && (
                <p className="field-help">Whole words. Put * at the start or end to match part of a word</p>
            )}
            {ruleType === "attachments" && (
                <p className="field-help">
                    File extensions such as exe, scr, bat, js, ps1, zip (one per line when pasting). Block mode already
                    blocks {DANGEROUS_ATTACHMENT_EXTENSIONS.length} built-in dangerous extensions even with an empty
                    list
                </p>
            )}
            {(ruleType === "attachments" || ruleType === "domains") && (
                <ChoiceField
                    label={ruleType === "attachments" ? "Attachment match mode" : "Domain match mode"}
                    value={String(values.domainMode)}
                    onChange={(value) => edit("domainMode", value)}
                    disabled={disabled}
                    options={
                        ruleType === "attachments"
                            ? [
                                  { value: "block", label: "Block dangerous and listed extensions" },
                                  { value: "allow", label: "Allow only listed extensions" },
                              ]
                            : [
                                  { value: "block", label: "Block listed domains" },
                                  { value: "allow", label: "Allow listed domains" },
                              ]
                    }
                />
            )}
            <SearchPicker
                {...picks}
                label="Rule channels"
                options={channels}
                multiple
                value={JSON.parse(String(values.channelIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
            />
            <SearchPicker
                {...picks}
                label="Exempt channels"
                options={channels}
                multiple
                value={JSON.parse(String(values.exemptChannelIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("exemptChannelIds", JSON.stringify(ids))}
            />
            <SearchPicker
                {...picks}
                label="Exempt roles"
                options={roles}
                multiple
                value={JSON.parse(String(values.exemptRoleIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("exemptRoleIds", JSON.stringify(ids))}
            />
            {ruleType === "attachments" && (
                <AttachmentPreview values={values} props={props} existing={Boolean(existing)} />
            )}
        </>
    )
}

// A synthetic upload only. Use the same extension matcher as protection.ts, with no message or member data.
function AttachmentPreview({
    values,
    props,
    existing,
}: {
    values: FormValues
    props: ConfigSectionProps<"moderation">
    existing: boolean
}) {
    const [filename, setFilename] = useState("sample.exe")
    const [channel, setChannel] = useState("")
    const [role, setRole] = useState("")
    const { settings, rules } = props.remote.data
    const samples = new Set(["sample.exe", "sample.zip", "sample.png", "sample.pdf", "no-extension", filename])
    for (const pattern of JSON.parse(String(values.patterns)) as string[]) {
        if (isValidAttachmentExtension(pattern)) samples.add(`sample.${normalizeAttachmentExtension(pattern)}`)
    }
    const saved = rules.filter(
        (rule) => rule.type === "attachments" && !props.removedDefinitions?.includes(`rule:${rule.name}`),
    )
    const result = (candidates: AutomodRule[]) => {
        if (!settings.automodEnabled) return "Automod off"
        if (
            !channel &&
            candidates.some((rule) => rule.enabled && (rule.channelIds.length || rule.exemptChannelIds.length))
        )
            return "Choose a sample channel"
        if (role && Object.values(settings.staffRoleIds).some((ids) => ids.includes(role))) return "Staff role exempt"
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
        if (!hit) return "No matching attachment rule"
        const action = hit.action === "timeout" ? `timeout for ${hit.durationSeconds}s` : hit.action
        return `${hit.name} · ${settings.automodMode === "dry-run" ? `log only (dry run, set to ${action})` : action}`
    }
    function previewDraft() {
        try {
            const draft = ruleValue(values)
            if (!existing && rules.some((rule) => rule.name === draft.name)) return "Choose a different rule name"
            return result([...saved.filter((rule) => rule.name !== draft.name), draft])
        } catch (error) {
            if (error instanceof FormInputError) return error.message
            throw error
        }
    }
    return (
        <fieldset className="mapping-row">
            <legend>Try a sample attachment</legend>
            <ChoiceField
                label="Sample file"
                value={filename}
                disabled={false}
                onChange={setFilename}
                options={Array.from(samples, (value) => ({
                    value,
                    label: value,
                }))}
            />
            <SearchPicker
                label="Sample channel"
                options={messageChannels(props.catalog)}
                value={channel ? [channel] : []}
                onChange={(ids) => setChannel(ids[0] ?? "")}
            />
            <SearchPicker
                label="Sample member role"
                options={selectableRoles(props.catalog)}
                value={role ? [role] : []}
                onChange={(ids) => setRole(ids[0] ?? "")}
            />
            <div role="status">
                <p>Saved · {result(saved)}</p>
                <p>
                    <strong>With this edit · {previewDraft()}</strong>
                </p>
            </div>
            <span className="field-help">
                Local example for a regular member. Only loaded attachment rules and the saved automod mode apply. Other
                rules, join protections and live permissions can change the outcome
            </span>
        </fieldset>
    )
}
