import { PolicyForms, PolicyGroup } from "./policy-group"
import { useContext } from "react"
import { ALERT_EXPECTED_LIMIT, ALERT_INVITE_PAGE } from "@neonflux/contracts/alerts"
import type { AlertAction, AlertKind } from "@neonflux/contracts/alerts"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { IdList } from "./configuration-fields"
import { idsValue } from "./configuration-values"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { localTime } from "./time"

interface AlertsPresetValues extends Record<string, boolean> {
    invites: boolean
    bots: boolean
    webhooks: boolean
    privileges: boolean
    impersonation: boolean
    kickBots: boolean
    deleteWebhooks: boolean
    removePermissions: boolean
}

const ALERTS_PRESETS: readonly FeaturePreset<AlertsPresetValues>[] = [
    {
        id: "essential",
        label: "Essential watch",
        summary: "Bots, webhooks, privileges and impersonation · alerts only",
        values: {
            invites: false,
            bots: true,
            webhooks: true,
            privileges: true,
            impersonation: true,
            kickBots: false,
            deleteWebhooks: false,
            removePermissions: false,
        },
    },
    {
        id: "full",
        label: "Full watch",
        summary: "All 5 alert signals · no automatic actions",
        values: {
            invites: true,
            bots: true,
            webhooks: true,
            privileges: true,
            impersonation: true,
            kickBots: false,
            deleteWebhooks: false,
            removePermissions: false,
        },
    },
    {
        id: "active",
        label: "Active defense",
        summary: "All 5 alerts · automatic protective actions",
        values: {
            invites: true,
            bots: true,
            webhooks: true,
            privileges: true,
            impersonation: true,
            kickBots: true,
            deleteWebhooks: true,
            removePermissions: true,
        },
    },
]

const alerts: ReadonlyArray<readonly [AlertKind, string, string]> = [
    [
        "invites",
        "Invite logs",
        "Log created and deleted invites (flagging never-expiring or unlimited ones) and show staff which invite each new member used (paused during join bursts)",
    ],
    ["bots", "Unexpected bots", "Alert when a bot joins that is not marked expected below"],
    [
        "webhooks",
        "Unexpected webhooks",
        "Alert when a webhook that is not marked expected is created or changed, with who did it. Needs View activity log",
    ],
    [
        "privileges",
        "Privilege changes",
        "Alert when a role gains Administrator, Manage community, Manage roles, Manage channels, Manage webhooks, Ban members, Kick members or Time out members, or a member gains such a role, with who did it. Needs View activity log",
    ],
    [
        "impersonation",
        "Impersonation",
        "Alert when a member's username, global display name or server nickname closely matches the owner's or a staff member's name. Needs Manage community",
    ],
]
// The action under each alert that can act
const actions: Partial<Record<AlertKind, readonly [AlertAction, string, string]>> = {
    bots: [
        "kickBots",
        "Kick unexpected bots",
        "Kick a bot that joins and is not marked expected, when NeonFlux has Kick members and a higher role",
    ],
    webhooks: [
        "deleteWebhooks",
        "Delete unexpected webhooks",
        "Delete a new webhook that is not marked expected, unless the server owner or an expected bot created it. Changed webhooks are only reported. Needs Manage webhooks",
    ],
    privileges: [
        "removePermissions",
        "Remove gained permissions",
        "Take back the listed permissions a role gained, unless the server owner or an expected bot made the change. A member given a role is only reported. Needs Manage roles and a higher role than that role",
    ],
}
const when = (iso: string | null) => (iso ? localTime(iso) : "Never")

export function AlertsSettings(props: ConfigSectionProps<"alerts">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        settings = data.settings
    // The website knows only who owns the server. The bot checks the owner or Administrator rule when it applies a change
    const owner = props.catalog?.ownerId !== undefined && props.catalog.ownerId === props.userId
    const channelName = (id: string) =>
        props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    // Each expected list is edited whole, so many IDs are pasted, replaced or cleared in one save
    const expected = [
        ["bot", "Expected bots", settings.expectedBotIds],
        ["webhook", "Expected webhooks", settings.expectedWebhookIds],
    ] as const
    // The invite list shows one page, and a revocation or page change names the page to read next
    const offset = data.invites?.offset ?? 0,
        page = (start: number) => (start > 0 ? { offset: start } : {})
    const fresh = useContext(ConfigurationFreshContext)
    const awaitingQueuedOrConfigured = Boolean(
        jobs?.some((job) => job.state === "queued" || (job.state as string) === "configured"),
    )
    const presetGroup = useFeaturePresetGroup<AlertsPresetValues>({
        invites: settings.invites,
        bots: settings.bots,
        webhooks: settings.webhooks,
        privileges: settings.privileges,
        impersonation: settings.impersonation,
        kickBots: settings.kickBots,
        deleteWebhooks: settings.deleteWebhooks,
        removePermissions: settings.removePermissions,
    })
    return (
        <PolicyForms
            summary={
                <>
                    <h2>Security alerts</h2>
                    <p className="muted">
                        Route the Security group in Channel logs to a staff-only channel so invite codes stay private.
                        Actions below only run when their alert is on
                    </p>
                    <FeaturePresetsBar
                        presets={ALERTS_PRESETS}
                        values={presetGroup.values}
                        apply={presetGroup.apply}
                        disabled={!props.connected || !fresh || awaitingQueuedOrConfigured}
                        hint="Fill starter values into the alert and action forms below without changing expected lists, then save when ready"
                    />
                    <p className="field-help">
                        Manage community is required. Only the owner or an Administrator can enable automatic actions.
                        Rows include unsaved edits. Each form saves separately
                    </p>
                </>
            }
        >
            {alerts.map(([kind, title, description]) => {
                const action = actions[kind]
                return (
                    <PolicyGroup
                        key={kind}
                        title={
                            <span
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr)",
                                    gap: "12px",
                                }}
                            >
                                <span>{title}</span>
                                <span>Alert · {presetGroup.values[kind] ? "On" : "Off"}</span>
                                <span>
                                    {action
                                        ? `Action · ${!presetGroup.values[action[0]] ? "Off" : presetGroup.values[kind] ? "On" : "Paused"}`
                                        : "Alert only"}
                                </span>
                            </span>
                        }
                    >
                        <div
                            style={{
                                display: "grid",
                                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))",
                                gap: "12px",
                            }}
                        >
                            <div>
                                <ConfigForm<"alerts">
                                    {...common}
                                    title={title}
                                    description={description}
                                    submitLabel={`Save ${title.toLowerCase()}`}
                                    snapshot={{ revision, values: { enabled: settings[kind] } }}
                                    operation={(values) => ({
                                        type: "set",
                                        alert: kind,
                                        enabled: Boolean(values.enabled),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <>
                                            <FeaturePresetSync
                                                signal={presetGroup.signal}
                                                values={values}
                                                edit={edit}
                                                disabled={disabled}
                                                fields={{ enabled: kind }}
                                                sync={presetGroup.sync}
                                            />
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(values.enabled)}
                                                    disabled={disabled}
                                                    onChange={(event) => edit("enabled", event.target.checked)}
                                                />
                                                {title} on
                                            </label>
                                        </>
                                    )}
                                />
                            </div>
                            {action && (
                                <div>
                                    <ConfigForm<"alerts">
                                        {...common}
                                        title={action[1]}
                                        description={`${action[2]}. ${owner ? "Every action starts off" : "Turning it on needs the server owner or an Administrator. Any alerts manager can turn it off"}`}
                                        submitLabel={`Save ${action[1].toLowerCase()}`}
                                        snapshot={{ revision, values: { enabled: settings[action[0]] } }}
                                        operation={(values) => ({
                                            type: "action",
                                            action: action[0],
                                            enabled: Boolean(values.enabled),
                                        })}
                                        fields={(values, edit, disabled) => (
                                            <>
                                                <FeaturePresetSync
                                                    signal={presetGroup.signal}
                                                    values={values}
                                                    edit={edit}
                                                    disabled={disabled}
                                                    fields={{ enabled: action[0] }}
                                                    sync={presetGroup.sync}
                                                />
                                                <label>
                                                    <input
                                                        type="checkbox"
                                                        checked={Boolean(values.enabled)}
                                                        disabled={disabled}
                                                        onChange={(event) => edit("enabled", event.target.checked)}
                                                    />
                                                    {action[1]} on
                                                </label>
                                            </>
                                        )}
                                    />
                                </div>
                            )}
                        </div>
                    </PolicyGroup>
                )
            })}
            {expected.map(([kind, title, ids]) => (
                <ConfigForm<"alerts">
                    {...common}
                    key={kind}
                    title={title}
                    description={`An expected ${kind} raises no alert. Saving replaces the whole list, up to ${ALERT_EXPECTED_LIMIT.toLocaleString("en-US")} IDs`}
                    submitLabel={`Save ${title.toLowerCase()}`}
                    snapshot={{ revision, values: { ids: JSON.stringify(ids) } }}
                    operation={(values) => ({
                        type: "expected-set",
                        kind,
                        ids: idsValue(values.ids, ALERT_EXPECTED_LIMIT, title.toLowerCase()),
                    })}
                    fields={(values, edit, disabled) => (
                        <IdList
                            label={title}
                            value={String(values.ids)}
                            onChange={(value) => edit("ids", value)}
                            disabled={disabled}
                            max={ALERT_EXPECTED_LIMIT}
                        />
                    )}
                />
            ))}
            <ConfigForm<"alerts">
                {...common}
                title="Invites"
                description={`NeonFlux reads the server's invites with its own permissions, which needs Manage community, and lists them with their codes, newest first, ${ALERT_INVITE_PAGE} at a time`}
                submitLabel="Refresh invite list"
                persistDraft={false}
                snapshot={{ revision, values: { refresh: false } }}
                operation={() => ({ type: "invites-refresh" })}
                fields={(values, edit, disabled) => (
                    <>
                        {data.invites ? (
                            <p className="field-help">
                                Read {localTime(data.invites.readAt)}. {data.invites.invites.length}{" "}
                                {data.invites.invites.length === 1 ? "invite" : "invites"}
                                {offset ? `, from invite ${offset + 1}` : ""}
                                {data.invites.more ? ", and the server has older ones" : ""}
                            </p>
                        ) : (
                            <p className="field-help">Not read yet</p>
                        )}
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.refresh)}
                                disabled={disabled}
                                onChange={(event) => edit("refresh", event.target.checked)}
                            />
                            Read the current invites
                        </label>
                    </>
                )}
            />
            {data.invites?.invites.map((invite) => {
                const flags = [
                    ...(invite.expiresAt === null ? ["never expires"] : []),
                    ...(invite.maxUses === 0 ? ["unlimited uses"] : []),
                    ...(invite.temporary ? ["temporary membership"] : []),
                ]
                return (
                    <ConfigForm<"alerts">
                        {...common}
                        key={invite.ref}
                        draftKey={invite.ref}
                        title={`Invite ${invite.code ? `${invite.code} ` : ""}to ${channelName(invite.channelId)}`}
                        description={`Created by ${invite.inviterId ?? "unknown"} on ${when(invite.createdAt)}. ${invite.uses} of ${invite.maxUses || "unlimited"} uses. Expires: ${when(invite.expiresAt)}${flags.length ? `. Flagged: ${flags.join(", ")}` : ""}`}
                        submitLabel="Revoke invite"
                        snapshot={{ revision, values: { confirm: false } }}
                        operation={() => ({ type: "invite-revoke", ref: invite.ref, ...page(offset) })}
                        fields={(values, edit, disabled) => (
                            <label>
                                <input
                                    type="checkbox"
                                    className="confirm-check"
                                    checked={Boolean(values.confirm)}
                                    disabled={disabled}
                                    onChange={(event) => edit("confirm", event.target.checked)}
                                />
                                Confirm revoking this invite. Members who joined with it stay
                            </label>
                        )}
                    />
                )
            })}
            {offset > 0 && (
                <ConfigForm<"alerts">
                    {...common}
                    title="Newer invites"
                    description={`Read the ${ALERT_INVITE_PAGE} invites before these`}
                    submitLabel="Show newer invites"
                    submitUnchanged
                    snapshot={{ revision, values: {} }}
                    operation={() => ({ type: "invites-refresh", ...page(offset - ALERT_INVITE_PAGE) })}
                    fields={() => null}
                />
            )}
            {data.invites?.more && (
                <ConfigForm<"alerts">
                    {...common}
                    title="Older invites"
                    description={`Read the ${ALERT_INVITE_PAGE} invites after these`}
                    submitLabel="Show older invites"
                    submitUnchanged
                    snapshot={{ revision, values: {} }}
                    operation={() => ({ type: "invites-refresh", offset: offset + ALERT_INVITE_PAGE })}
                    fields={() => null}
                />
            )}
        </PolicyForms>
    )
}
