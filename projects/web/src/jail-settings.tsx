import { publicationChannels } from "./catalog-options"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idValue } from "./configuration-values"
import { OwnerNote } from "./form-parts"
import { Guard, Guards, switchField } from "./protect-parts"
import { SearchPicker } from "./search-picker"

export function JailSettings(props: ConfigSectionProps<"jail">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" }
    const { settings, setup } = data
    const channelName = (id: string) => {
        const name = props.catalog?.channels.find((channel) => channel.id === id)?.name
        return name ? `#${name}` : `Channel ${id}`
    }
    const roleName = (id: string) => props.catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`
    const single = (value: unknown) => (typeof value === "string" && value ? [value] : [])
    const channels = publicationChannels(props.catalog)
    const roles = props.catalog?.roles.filter((role) => role.id !== props.remote.serverId) ?? []
    const picks = { catalog: true, loading: props.catalogLoading, allowManual: props.catalogError }
    const ready = Boolean(settings.roleId && settings.channelId),
        running = setup?.state === "running",
        problems = (setup?.problems.length ?? 0) + (setup?.moreProblems ?? 0)
    const setupForm = (
        <ConfigForm<"jail">
            {...common}
            connected={common.connected && !running}
            draftKey="setup"
            title="Set up jail"
            fieldLabels={{ channelId: "Jail channel" }}
            submitLabel={ready ? "Close the channels again" : "Set up jail"}
            submitUnchanged
            snapshot={{ revision, values: { channelId: "" } }}
            operation={(values) => ({
                type: "setup",
                ...(values.channelId ? { channelId: String(values.channelId) } : {}),
            })}
            fields={(values, edit, disabled) =>
                ready ? null : (
                    <details>
                        <summary>Use a channel that exists</summary>
                        <SearchPicker
                            {...picks}
                            label="Jail channel (optional)"
                            options={channels}
                            value={single(values.channelId)}
                            disabled={disabled}
                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                        />
                    </details>
                )
            }
        />
    )
    const power = (
        <ConfigForm<"jail">
            {...common}
            power
            draftKey="module"
            title="Jail"
            snapshot={{ revision, values: { enabled: settings.enabled } }}
            operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
            fields={switchField("enabled", "Jail")}
        />
    )
    return (
        <div className="role-section">
            {power}
            <OwnerNote section={props} />
            <Guards
                name={
                    !ready
                        ? "No jail yet"
                        : !data.count
                          ? "Nobody is in jail"
                          : `${data.count} ${data.count === 1 ? "member" : "members"} in jail${settings.enabled ? "" : ", also while this is off"}`
                }
                tone={problems ? "warn" : undefined}
            >
                {!ready ? (
                    <div className="guard-part">
                        <p>Makes a role and a channel, and closes every other channel to that role</p>
                        {setupForm}
                    </div>
                ) : (
                    <>
                        <Guard name="Jail someone in chat" value={<code>{props.prefix ?? "!"}mod jail @member</code>} />
                        <Guard
                            name="Closed channels"
                            value={
                                !setup
                                    ? undefined
                                    : running
                                      ? `${setup.done} of ${setup.total}`
                                      : problems
                                        ? `${problems} still open`
                                        : `All ${setup.total}`
                            }
                            warn={problems > 0}
                        >
                            {problems > 0 && setup && (
                                <ul className="panel-list">
                                    {setup.problems.map((problem) => (
                                        <li key={problem.channelId}>
                                            {channelName(problem.channelId)}:{" "}
                                            {problem.state === "failed" ? "Failed" : "Not confirmed"}
                                        </li>
                                    ))}
                                    {setup.moreProblems > 0 && <li>And {setup.moreProblems} more</li>}
                                </ul>
                            )}
                            {setupForm}
                        </Guard>
                        <Guard name="Jail role" value={settings.roleId ? roleName(settings.roleId) : "None"}>
                            <ConfigForm<"jail">
                                {...common}
                                draftKey="role"
                                title="Jail role"
                                fieldLabels={{ roleId: "Jail role" }}
                                snapshot={{ revision, values: { roleId: settings.roleId ?? "" } }}
                                operation={(values) => ({ type: "role", roleId: idValue(values.roleId, "jail role") })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <SearchPicker
                                            {...picks}
                                            label="Jail role"
                                            options={roles}
                                            value={single(values.roleId)}
                                            disabled={disabled}
                                            onChange={(ids) => edit("roleId", ids[0] ?? "")}
                                        />
                                        {data.count > 0 && (
                                            <p className="field-help">It cannot change while someone is in jail</p>
                                        )}
                                    </>
                                )}
                            />
                        </Guard>
                        <Guard
                            name="Jail channel"
                            value={settings.channelId ? channelName(settings.channelId) : "None"}
                        >
                            <ConfigForm<"jail">
                                {...common}
                                draftKey="channel"
                                title="Jail channel"
                                fieldLabels={{ channelId: "Jail channel" }}
                                snapshot={{ revision, values: { channelId: settings.channelId ?? "" } }}
                                operation={(values) => ({
                                    type: "channel",
                                    channelId: idValue(values.channelId, "jail channel"),
                                })}
                                fields={(values, edit, disabled) => (
                                    <SearchPicker
                                        {...picks}
                                        label="Jail channel"
                                        options={channels}
                                        value={single(values.channelId)}
                                        disabled={disabled}
                                        onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                    />
                                )}
                            />
                        </Guard>
                    </>
                )}
            </Guards>
        </div>
    )
}
