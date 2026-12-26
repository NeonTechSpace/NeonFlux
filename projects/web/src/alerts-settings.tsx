import { useContext } from "react"
import { ALERT_EXPECTED_LIMIT, ALERT_INVITE_PAGE } from "@neonflux/contracts/alerts"
import type { AlertAction, AlertKind } from "@neonflux/contracts/alerts"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { IdList } from "./configuration-fields"
import { idsValue } from "./configuration-values"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { Check, Guard, Guards, switchField } from "./protect-parts"
import { localTime } from "./time"

interface Alert {
    kind: AlertKind
    name: string
    act?: { action: AlertAction; name: string; does: string }
    fine?: { kind: "bot" | "webhook"; label: string }
}
const alerts: readonly Alert[] = [
    {
        kind: "bots",
        name: "An unknown bot joins",
        act: {
            action: "kickBots",
            name: "Kick it right away",
            does: "kicks it",
        },
        fine: { kind: "bot", label: "Known bots" },
    },
    {
        kind: "webhooks",
        name: "An unknown webhook appears or changes",
        act: {
            action: "deleteWebhooks",
            name: "Delete new ones right away",
            does: "deletes it",
        },
        fine: { kind: "webhook", label: "Known webhooks" },
    },
    {
        kind: "privileges",
        name: "Someone gains dangerous permissions",
        act: {
            action: "removePermissions",
            name: "Take them back from the role",
            does: "takes them back",
        },
    },
    {
        kind: "impersonation",
        name: "Someone copies a staff name",
    },
    {
        kind: "invites",
        name: "Invites are made, deleted and used",
    },
]
type Switches = Record<AlertKind | AlertAction, boolean>
const kinds = alerts.map(({ kind }) => kind),
    acts = alerts.flatMap(({ act }) => (act ? [act.action] : []))
const switches = (on: (kind: AlertKind) => boolean, act: boolean) =>
    Object.fromEntries([...kinds.map((kind) => [kind, on(kind)]), ...acts.map((action) => [action, act])]) as Switches
/** Up to eight switches in one press. Each saves like a flipped switch, one after the other */
const sets: readonly FeaturePreset<Switches>[] = [
    {
        id: "essential",
        label: "Essential watch",
        summary: "Everything but invites",
        values: switches((kind) => kind !== "invites", false),
    },
    { id: "full", label: "Full watch", summary: "Every alert", values: switches(() => true, false) },
    {
        id: "active",
        label: "Active defense",
        summary: "Every alert, and NeonFlux acts right away",
        values: switches(() => true, true),
    },
]
const when = (iso: string | null) => (iso ? localTime(iso) : "never")

export function AlertsSettings(props: ConfigSectionProps<"alerts">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" },
        settings = data.settings
    // The website knows only who owns the server. The bot checks the owner or Administrator rule when it applies a change
    const owner = props.catalog?.ownerId !== undefined && props.catalog.ownerId === props.userId
    const channelName = (id: string) => {
        const name = props.catalog?.channels.find((channel) => channel.id === id)?.name
        return name ? `#${name}` : `channel ${id}`
    }
    const fresh = useContext(ConfigurationFreshContext),
        waiting = Boolean(jobs?.some((job) => job.state === "queued")),
        group = useFeaturePresetGroup<Switches>(
            Object.fromEntries([...kinds, ...acts].map((key) => [key, settings[key]])) as Switches,
        )
    /** Lets a ready-made set reach the one switch of a form */
    const follow = (
        key: AlertKind | AlertAction,
        values: Record<string, string | boolean>,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <FeaturePresetSync
            signal={group.signal}
            values={values}
            edit={edit}
            disabled={disabled}
            fields={{ enabled: key }}
            sync={group.sync}
        />
    )
    const expected = { bot: settings.expectedBotIds, webhook: settings.expectedWebhookIds }
    // The invite list shows one page, and a revocation or page change names the page to read next
    const offset = data.invites?.offset ?? 0,
        page = (start: number) => (start > 0 ? { offset: start } : {})
    /** A button that has the bot read a page of invites */
    const read = (title: string, submitLabel: string, start: number) => (
        <ConfigForm<"alerts">
            {...common}
            key={title}
            title={title}
            submitLabel={submitLabel}
            submitUnchanged
            snapshot={{ revision, values: {} }}
            operation={() => ({ type: "invites-refresh", ...page(start) })}
            fields={() => null}
        />
    )
    return (
        <div className="role-section">
            <Guards
                name="Tell staff about"
                note={
                    !data.channelIds
                        ? undefined
                        : data.channelIds.length
                          ? `In ${data.channelIds.map(channelName).join(" and ")}`
                          : "No log channel takes them yet, so nobody is told"
                }
                tone={data.channelIds?.length === 0 ? "warn" : undefined}

                control={
                    props.openSection && (
                        <button type="button" className="secondary" onClick={() => props.openSection?.("logs")}>
                            Choose their channel
                        </button>
                    )
                }
            >
                <div className="guard-part">
                    <FeaturePresetsBar
                        presets={sets}
                        values={group.values}
                        apply={group.apply}
                        disabled={!props.connected || !fresh || waiting}
                    />
                </div>
                {alerts.map(({ kind, name, act, fine }) => (
                    <Guard
                        key={kind}
                        name={name}
                        value={act && settings[kind] && settings[act.action] ? `NeonFlux ${act.does}` : undefined}
                        control={
                            <ConfigForm<"alerts">
                                {...common}
                                title={name}
                                snapshot={{ revision, values: { enabled: settings[kind] } }}
                                operation={(values) => ({ type: "set", alert: kind, enabled: Boolean(values.enabled) })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        {follow(kind, values, edit, disabled)}
                                        {switchField("enabled", name)(values, edit, disabled)}
                                    </>
                                )}
                            />
                        }
                    >
                        {act && (
                            <>
                                <ConfigForm<"alerts">
                                    {...common}
                                    draftKey={act.action}
                                    title={act.name}
                                    snapshot={{ revision, values: { enabled: settings[act.action] } }}
                                    operation={(values) => ({
                                        type: "action",
                                        action: act.action,
                                        enabled: Boolean(values.enabled),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <>
                                            {follow(act.action, values, edit, disabled)}{" "}
                                            <Check
                                                label={act.name}
                                                help={
                                                    settings[act.action] && !settings[kind]
                                                        ? "Waits until the alert itself is on"
                                                        : owner
                                                          ? undefined
                                                          : "Only the owner or an Administrator can turn this on"
                                                }
                                                checked={Boolean(values.enabled)}
                                                disabled={disabled}
                                                onChange={(checked) => edit("enabled", checked)}
                                            />
                                        </>
                                    )}
                                />
                                {fine && (
                                    <ConfigForm<"alerts">
                                        {...common}
                                        title={fine.label}
                                        fieldLabels={{ ids: fine.label }}
                                        snapshot={{ revision, values: { ids: JSON.stringify(expected[fine.kind]) } }}
                                        operation={(values) => ({
                                            type: "expected-set",
                                            kind: fine.kind,
                                            ids: idsValue(values.ids, ALERT_EXPECTED_LIMIT, fine.label.toLowerCase()),
                                        })}
                                        fields={(values, edit, disabled) => (
                                            <IdList
                                                label={fine.label}
                                                value={String(values.ids)}
                                                onChange={(value) => edit("ids", value)}
                                                disabled={disabled}
                                                max={ALERT_EXPECTED_LIMIT}
                                            />
                                        )}
                                    />
                                )}
                            </>
                        )}
                    </Guard>
                ))}
            </Guards>

            <Guards
                name={
                    data.invites
                        ? `${data.invites.invites.length || "No"} ${data.invites.invites.length === 1 ? "invite" : "invites"}${offset ? `, from number ${offset + 1}` : ""}, read ${localTime(data.invites.readAt)}`
                        : "Invites to this server"
                }
                control={read("Invite list", data.invites ? "Read them again" : "Show the invites", 0)}
            >
                {data.invites?.invites.map((invite) => {
                    const flags = [
                        ...(invite.expiresAt === null ? ["Never expires"] : []),
                        ...(invite.maxUses === 0 ? ["No limit of uses"] : []),
                        ...(invite.temporary ? ["Temporary membership"] : []),
                    ]
                    const title = `Invite ${invite.code ? `${invite.code} ` : ""}to ${channelName(invite.channelId)}`
                    return (
                        <Guard
                            key={invite.ref}
                            row={invite.ref}
                            name={title}
                            value={flags[0] ?? `${invite.uses} of ${invite.maxUses} used`}
                            warn={flags.length > 0}
                        >
                            {() => (
                                <ConfigForm<"alerts">
                                    {...common}
                                    draftKey={invite.ref}
                                    title={title}
                                    submitLabel="Revoke invite"
                                    snapshot={{ revision, values: { confirm: false } }}
                                    operation={() => ({ type: "invite-revoke", ref: invite.ref, ...page(offset) })}
                                    fields={(values, edit, disabled) => (
                                        <>
                                            <p>
                                                Made by{" "}
                                                {invite.inviterId ? `member ${invite.inviterId}` : "someone unknown"} on{" "}
                                                {when(invite.createdAt)}.{" "}
                                                {invite.expiresAt && `Expires: ${when(invite.expiresAt)}. `}Used{" "}
                                                {invite.maxUses
                                                    ? `${invite.uses} of ${invite.maxUses} times`
                                                    : invite.uses === 1
                                                      ? "once"
                                                      : `${invite.uses} times`}
                                                {flags.map((flag) => `. ${flag}`)}
                                            </p>
                                            <label className="confirm-check">
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(values.confirm)}
                                                    disabled={disabled}
                                                    onChange={(event) => edit("confirm", event.target.checked)}
                                                />
                                                Revoke this invite for good
                                            </label>
                                        </>
                                    )}
                                />
                            )}
                        </Guard>
                    )
                })}
                {(offset > 0 || data.invites?.more) && (
                    <div className="guard-part guard-pages">
                        {offset > 0 && read("Newer invites", "Show newer invites", offset - ALERT_INVITE_PAGE)}
                        {data.invites?.more && read("Older invites", "Show older invites", offset + ALERT_INVITE_PAGE)}
                    </div>
                )}
            </Guards>
        </div>
    )
}
