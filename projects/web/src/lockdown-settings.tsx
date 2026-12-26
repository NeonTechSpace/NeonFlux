import { useEffect, useRef } from "react"
import type { ReactNode } from "react"
import type { LockdownFeatureToggle, LockdownView } from "@neonflux/contracts/lockdown"
import { LOCKDOWN_CHANNEL_LIMIT } from "@neonflux/contracts/lockdown"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { confirmValue, idsValue } from "./configuration-values"
import { Guard, Guards, switchField } from "./protect-parts"
import { SearchPicker } from "./search-picker"
import { localTime } from "./time"

const stateText: Record<LockdownView["state"] | "none", string> = {
    none: "The server is open",
    locking: "Locking the server",
    active: "The server is locked",
    restoring: "Opening the server again",
    ended: "The server is open",
}
const toggleLabels: Record<LockdownFeatureToggle, string> = {
    INVITES_DISABLED: "Invites are paused",
    MEMBER_DMS_DISABLED: "Direct messages between members are paused",
}
const unpausedLabels: Record<LockdownFeatureToggle, string> = {
    INVITES_DISABLED: "Invites could not be paused",
    MEMBER_DMS_DISABLED: "Direct messages between members could not be paused",
}
const channels = (count: number) => `${count} ${count === 1 ? "channel" : "channels"}`

/** One large button, and only after it the reason and the button that acts. Two presses, so nobody locks or opens a server by accident */
function Armed({
    label,
    armed,
    arm,
    disabled,
    danger,
    children,
}: {
    label: string
    armed: boolean
    arm: (armed: boolean) => void
    disabled: boolean
    danger: boolean
    children: ReactNode
}) {
    const group = useRef<HTMLDivElement>(null),
        was = useRef(armed)
    // The pressed button is gone, so focus moves to what took its place. A field would open a phone's keyboard over it
    useEffect(() => {
        if (armed && !was.current) group.current?.focus()
        was.current = armed
    }, [armed])
    if (!armed)
        return (
            <button
                type="button"
                className={`lockdown-button ${danger ? "danger-button" : "secondary"}`}
                disabled={disabled}
                onClick={() => arm(true)}
            >
                {label}
            </button>
        )
    return (
        <div ref={group} className="lockdown-armed" data-armed role="group" aria-label={label} tabIndex={-1}>
            <button type="button" className="secondary" disabled={disabled} onClick={() => arm(false)}>
                Cancel
            </button>
            {children}
        </div>
    )
}

export function LockdownSettings(props: ConfigSectionProps<"lockdown">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" },
        { settings, lockdown: row } = data
    const on = row?.state === "locking" || row?.state === "active",
        restoring = row?.state === "restoring",
        // What the last lockdown paused and Fluxer did not let it give back
        stillPaused = row?.state === "ended" ? (row.pausedToggles ?? []) : [],
        channelsOwed = !!row && row.counts.failed + row.counts.uncertain > 0,
        owes = channelsOwed || stillPaused.length > 0 || !!row?.failedToggles?.length,
        // An ended lockdown that owes channels refuses a new start, so the form offers what it needs
        lifts = on || (row?.state === "ended" && owes)
    const nameOf = (id: string) => {
        const name = props.catalog?.channels.find((channel) => channel.id === id)?.name
        return name ? `#${name}` : `Channel ${id}`
    }
    const pauses = { pauseInvites: Boolean(settings.pauseInvites), pauseMemberDms: Boolean(settings.pauseMemberDms) }
    const besides = [
        pauses.pauseInvites && "pauses invites",
        pauses.pauseMemberDms && "pauses direct messages between members",
        settings.endLiveStages && "ends live stages for good",
    ].filter(Boolean)
    const exempt = settings.exemptChannelIds,
        effects = [
            "Nobody can write in public channels until it is lifted",
            besides.length > 0 && `It also ${besides.join(", ").replace(/, ([^,]*)$/, " and $1")}`,
            exempt.length > 0 &&
                `It leaves out ${exempt.slice(0, 5).map(nameOf).join(", ")}${exempt.length > 5 ? ` and ${exempt.length - 5} more` : ""}`,
        ]
            .filter(Boolean)
            .join(". ")
    const count = row?.counts,
        waiting = count ? count.queued + count.writing : 0,
        // A channel is done once it is locked, or once it is open again
        done = count ? (restoring ? count.restored : count.locked) : 0,
        all = count ? done + waiting + count.failed + count.uncertain + (restoring ? count.locked : 0) : 0
    return (
        <div className="role-section">
            <section
                className="lockdown"
                aria-label="Lockdown"
                data-state={on ? "on" : restoring ? "restoring" : owes ? "owes" : "off"}
            >
                <div className="lockdown-now">
                    <h2 role="status">
                        {!on && !restoring && owes
                            ? channelsOwed
                                ? "Some channels are not back to normal"
                                : "The server is not back to normal"
                            : stateText[row?.state ?? "none"]}
                    </h2>
                    {row && (on || restoring || owes) && (
                        <p>
                            Since {localTime(row.startedAt)}
                            {row.origin === "antinuke" ? ", by anti-nuke" : ""}
                            {row.reason ? `: ${row.reason}` : ""}
                        </p>
                    )}
                    {row && count && (on || restoring || owes) && (
                        <>
                            <progress
                                max={Math.max(all, 1)}
                                value={done}
                                aria-label={restoring ? "Channels open again" : "Channels locked"}
                            />
                            <ul className="lockdown-facts">
                                <li>
                                    {channels(done)} {restoring ? "open again" : "locked"}
                                </li>
                                {waiting > 0 && <li>{channels(waiting)} to go</li>}
                                {count.failed > 0 && <li data-tone="problem">{channels(count.failed)} failed</li>}
                                {count.uncertain > 0 && (
                                    <li data-tone="problem">{channels(count.uncertain)} not confirmed</li>
                                )}
                                {count.skipped > 0 && <li>{channels(count.skipped)} left alone</li>}
                                {row.pausedToggles?.map((toggle) => (
                                    <li key={toggle} data-tone={row.state === "ended" ? "problem" : undefined}>
                                        {toggleLabels[toggle]}
                                    </li>
                                ))}
                                {row.failedToggles?.map((toggle) => (
                                    <li key={`failed-${toggle}`} data-tone="problem">
                                        {unpausedLabels[toggle]}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </div>
                {!restoring && (
                    <ConfigForm<"lockdown">
                        {...common}
                        key={lifts ? "lift" : "start"}
                        draftKey={lifts ? "lockdown-lift" : "lockdown-start"}
                        persistDraft={false}
                        title={lifts ? "Lift the lockdown" : "Start a lockdown"}
                        submitLabel={on ? "Lift it now" : lifts ? "Give them back" : "Start lockdown"}
                        snapshot={{
                            revision,
                            values: { confirm: false, reason: "" },
                            context: { lifts, state: row?.state ?? "none", ...(!lifts ? { settings } : {}) },
                        }}
                        operation={(values) => {
                            confirmValue(values.confirm, lifts ? "lifting the lockdown" : "locking the server")
                            const reason = String(values.reason ?? "").trim()
                            return { type: lifts ? "off" : "on", ...(reason ? { reason } : {}) }
                        }}
                        fields={(values, edit, disabled) => (
                            <Armed
                                label={
                                    on
                                        ? "Lift the lockdown"
                                        : !lifts
                                          ? "Lock the server"
                                          : channelsOwed
                                            ? "Give the channels back"
                                            : "Bring back what is paused"
                                }
                                danger={!lifts}
                                armed={Boolean(values.confirm)}
                                arm={(armed) => edit("confirm", armed)}
                                disabled={disabled || !props.connected}
                            >
                                {!lifts && <p>{effects}</p>}
                                <label>
                                    Reason (optional)
                                    <input
                                        type="text"
                                        maxLength={512}
                                        value={String(values.reason ?? "")}
                                        disabled={disabled}
                                        onChange={(event) => edit("reason", event.target.value)}
                                    />
                                </label>
                            </Armed>
                        )}
                    />
                )}
                {row && owes && (
                    <div className="lockdown-problems">
                        {row.problems.length > 0 && (
                            <ul>
                                {row.problems.slice(0, 10).map((problem) => (
                                    <li key={problem.channelId}>
                                        {nameOf(problem.channelId)}:{" "}
                                        {problem.state === "failed" ? "Failed" : "Not confirmed"}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {on && (row.counts.failed > 0 || !!row.failedToggles?.length) && (
                            <ConfigForm<"lockdown">
                                {...common}
                                draftKey="repeat-failed"
                                title="Failed channels"
                                submitLabel="Try the failed ones again"
                                submitUnchanged
                                snapshot={{ revision, values: {} }}
                                operation={() => ({ type: "on" })}
                                fields={() => null}
                            />
                        )}
                        {row.counts.uncertain > 0 && (
                            <ConfigForm<"lockdown">
                                {...common}
                                draftKey="repeat"
                                title="Channels to look at again"
                                submitLabel="Check the unconfirmed ones"
                                submitUnchanged
                                snapshot={{ revision, values: {} }}
                                operation={() => ({ type: "settle" })}
                                fields={() => null}
                            />
                        )}
                    </div>
                )}
            </section>

            <Guards name={on ? "The next lockdown also" : "A lockdown also"}>
                {(
                    [
                        ["pauseInvites", "Pauses invites"],
                        ["pauseMemberDms", "Pauses direct messages between members"],
                    ] as const
                ).map(([key, name]) => (
                    <Guard
                        key={key}
                        name={name}
                        control={
                            <ConfigForm<"lockdown">
                                {...common}
                                draftKey={key}
                                title={name}
                                snapshot={{ revision, values: { [key]: pauses[key] } }}
                                operation={(values) => ({ type: "toggles", ...pauses, [key]: Boolean(values[key]) })}
                                fields={switchField(key, name)}
                            />
                        }
                    />
                ))}
                <Guard
                    name="Ends live stages for good"
                    control={
                        <ConfigForm<"lockdown">
                            {...common}
                            draftKey="stages"
                            title="Ends live stages for good"
                            snapshot={{ revision, values: { enabled: Boolean(settings.endLiveStages) } }}
                            operation={(values) => ({ type: "stages", enabled: Boolean(values.enabled) })}
                            fields={switchField("enabled", "Ends live stages for good")}
                        />
                    }
                />
                <Guard
                    name="Leaves out"
                    value={
                        exempt.length
                            ? `${exempt.slice(0, 2).map(nameOf).join(", ")}${exempt.length > 2 ? ` and ${exempt.length - 2} more` : ""}`
                            : "No channel"
                    }
                >
                    <ConfigForm<"lockdown">
                        {...common}
                        draftKey="exempt"
                        title="Channels that stay open"
                        fieldLabels={{ channelIds: "Channels that stay open" }}
                        snapshot={{ revision, values: { channelIds: JSON.stringify(settings.exemptChannelIds) } }}
                        operation={(values) => ({
                            type: "exempt-set",
                            channelIds: idsValue(values.channelIds, LOCKDOWN_CHANNEL_LIMIT, "channels"),
                        })}
                        fields={(values, edit, disabled) => (
                            <SearchPicker
                                catalog
                                multiple
                                label="Channels that stay open"
                                options={props.catalog?.channels.filter((channel) => channel.type !== 4) ?? []}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={JSON.parse(String(values.channelIds)) as string[]}
                                disabled={disabled}
                                onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
                            />
                        )}
                    />
                </Guard>
            </Guards>
        </div>
    )
}
