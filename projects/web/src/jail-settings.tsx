import { publicationChannels } from "./catalog-options"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"

export function JailSettings(props: ConfigSectionProps<"jail">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const { settings, setup } = data
    const channelName = (id: string) =>
        props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    const roleName = (id: string) => props.catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`
    const single = (value: unknown) => (typeof value === "string" && value ? [value] : [])
    const channels = publicationChannels(props.catalog)
    const roles = props.catalog?.roles.filter((role) => role.id !== props.remote.serverId) ?? []
    return (
        <div className="role-section">
            <section className="panel" aria-label="Jail status">
                <h2>Jail</h2>
                <p>{settings.enabled ? "On" : "Off. Members already jailed stay jailed"}</p>
                <p className="muted">
                    Run !mod jail in chat to swap a member's roles for the jail role and restrict them to the jail
                    channel. Run !mod unjail to restore their roles
                </p>
                <h3>
                    {!settings.roleId || !settings.channelId
                        ? "Run setup or choose the missing items below"
                        : setup?.state === "running"
                          ? "Setting up channel restrictions"
                          : setup?.problems.length || setup?.moreProblems
                            ? "Check channel restrictions"
                            : settings.enabled
                              ? "Jail settings"
                              : "Turn on jail to allow new jails"}
                </h3>
                <ul className="panel-list">
                    <li>Role: {settings.roleId ? roleName(settings.roleId) : "None"}</li>
                    <li>Channel: {settings.channelId ? channelName(settings.channelId) : "None"}</li>
                    <li>New jails · {settings.enabled ? "Enabled" : "Off"}</li>
                    <li>
                        Jailed: {data.count}. Their names follow the rule of private cases, so !jail list shows them
                    </li>
                    {setup && (
                        <li>
                            Setup: {setup.state === "running" ? "Running, " : ""}
                            {setup.done} of {setup.total} channels
                        </li>
                    )}
                    {setup?.moreProblems ? <li>{setup.moreProblems} more channels need review</li> : null}
                    {setup?.problems.map((problem) => (
                        <li key={problem.channelId}>
                            {channelName(problem.channelId)}: {problem.state === "failed" ? "Failed" : "Not confirmed"}
                        </li>
                    ))}
                </ul>
            </section>
            <ConfigForm<"jail">
                {...common}
                connected={common.connected && setup?.state !== "running"}
                draftKey="setup"
                title="Set up jail"
                description="Enables jail. Makes the Jailed role and a jail channel when none is set, or uses the channel named here, then denies the role every other channel, one at a time. Needs the owner or an Administrator, and NeonFlux needs Manage roles and Manage channels"
                submitLabel="Run setup"
                submitUnchanged
                snapshot={{ revision, values: { channelId: "" } }}
                operation={(values) => ({
                    type: "setup",
                    ...(values.channelId ? { channelId: String(values.channelId) } : {}),
                })}
                fields={(values, edit, disabled) => (
                    <SearchPicker
                        catalog
                        label="Jail channel (optional)"
                        options={channels}
                        loading={props.catalogLoading}
                        allowManual={props.catalogError}
                        value={single(values.channelId)}
                        disabled={disabled}
                        onChange={(ids) => edit("channelId", ids[0] ?? "")}
                    />
                )}
            />
            <ConfigForm<"jail">
                {...common}
                draftKey="module"
                title="Jail on"
                description="Off stops new jails. Members already jailed stay jailed, and a length that ends still releases them"
                submitLabel="Save jail"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Jail on
                    </label>
                )}
            />
            <ConfigForm<"jail">
                {...common}
                draftKey="role"
                title="Jail role"
                description="A role you already have, ranked below NeonFlux and with no permissions. It can't change while members are jailed"
                submitLabel="Save role"
                snapshot={{ revision, values: { roleId: settings.roleId ?? "" } }}
                operation={(values) => ({ type: "role", roleId: idValue(values.roleId, "jail role") })}
                fields={(values, edit, disabled) => (
                    <SearchPicker
                        catalog
                        label="Jail role"
                        options={roles}
                        loading={props.catalogLoading}
                        allowManual={props.catalogError}
                        value={single(values.roleId)}
                        disabled={disabled}
                        onChange={(ids) => edit("roleId", ids[0] ?? "")}
                    />
                )}
            />
            <ConfigForm<"jail">
                {...common}
                draftKey="channel"
                title="Jail channel"
                description="The one channel a jailed member can see. Staff with a moderation staff role can read it too"
                submitLabel="Save channel"
                snapshot={{ revision, values: { channelId: settings.channelId ?? "" } }}
                operation={(values) => ({ type: "channel", channelId: idValue(values.channelId, "jail channel") })}
                fields={(values, edit, disabled) => (
                    <SearchPicker
                        catalog
                        label="Jail channel"
                        options={channels}
                        loading={props.catalogLoading}
                        allowManual={props.catalogError}
                        value={single(values.channelId)}
                        disabled={disabled}
                        onChange={(ids) => edit("channelId", ids[0] ?? "")}
                    />
                )}
            />
        </div>
    )
}
