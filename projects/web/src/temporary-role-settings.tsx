import {
    TEMPORARY_ROLE_DEFAULTS,
    TEMPORARY_ROLE_MAX_SECONDS,
    TEMPORARY_ROLE_MIN_SECONDS,
} from "@neonflux/contracts/temporary-roles"
import type { TemporaryRoleProblem } from "@neonflux/contracts/temporary-roles"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { durationText, durationValue, idValue, idsValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { selectableRoles } from "./catalog-options"
import { localTime } from "./time"

const temporaryDuration = (value: string | boolean | undefined, label: string) =>
    durationValue(value, TEMPORARY_ROLE_MIN_SECONDS, TEMPORARY_ROLE_MAX_SECONDS, label, {
        optional: true,
        rangeText: "from 1 minute to 100 years",
    })
const problems: Record<TemporaryRoleProblem, string> = {
    permission: "NeonFlux lacks Manage roles. Grant it to the NeonFlux role",
    role: "The role ranks at or above the NeonFlux role or has staff permissions. Move the NeonFlux role above it",
    refused: "Fluxer refused the role change",
    uncertain:
        "Fluxer did not confirm the last role change, so NeonFlux does not repeat it. An Administrator runs !temprole reconcile @member",
    unavailable: "NeonFlux could not read the member or the roles",
    waiting:
        "Waits for the member, who needs to accept the rules, or a timeout, quarantine or the DEFCON level blocks the role. NeonFlux tries again within 10 minutes",
}

export function TemporaryRoleSettings(props: ConfigSectionProps<"temproles">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const roleName = (id: string) => props.catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`,
        now = Date.now()
    const roles = selectableRoles(props.catalog),
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    function removalTime(input: FormValues[string] | undefined, roleId?: string, replace = false) {
        const defaults = data.settings.roles.find(
            (row) => row.roleId === roleId && !props.removedDefinitions?.includes(`role:${row.roleId}`),
        )
        let entered: number | null
        try {
            entered = temporaryDuration(input, "duration")
        } catch (error) {
            if (error instanceof FormInputError) return "Enter a valid duration to preview removal"
            throw error
        }
        const seconds = entered ?? (replace ? undefined : defaults?.defaultSeconds)
        if (!seconds) return roleId && !replace ? "This role has no default. Enter a duration" : null
        if (defaults?.maxSeconds && seconds > defaults.maxSeconds)
            return `Exceeds the role limit of ${durationText(defaults.maxSeconds)}`
        const source = replace
            ? "Replaces remaining time"
            : entered === null
              ? `Role default · ${durationText(seconds)}`
              : "Entered duration"
        return `${source} · If applied now, removal is due ${localTime(Date.now() + seconds * 1000)}`
    }
    const fields = (values: FormValues, edit: (key: string, value: string | boolean) => void, disabled: boolean) => (
        <>
            <label>
                Default duration
                <input
                    maxLength={16}
                    value={String(values.defaultSeconds)}
                    disabled={disabled}
                    onChange={(event) => edit("defaultSeconds", event.target.value)}
                />
            </label>
            <label>
                Longest duration
                <input
                    maxLength={16}
                    value={String(values.maxSeconds)}
                    disabled={disabled}
                    onChange={(event) => edit("maxSeconds", event.target.value)}
                />
            </label>
            {values.defaultSeconds && <span className="field-help">{removalTime(values.defaultSeconds)}</span>}
            <p className="field-help">
                Use s, m, h, d or w, such as 30m, 12h, 7d, 2w or 1d12h. Without a default, staff name a duration for
                each grant, and without a longest duration a grant lasts as long as staff choose
            </p>
        </>
    )
    const operation = (roleId: string) => (values: FormValues) => {
        const defaultSeconds = temporaryDuration(values.defaultSeconds, "default duration"),
            maxSeconds = temporaryDuration(values.maxSeconds, "longest duration")
        if (defaultSeconds !== null && maxSeconds !== null && defaultSeconds > maxSeconds)
            throw new FormInputError("The default duration is longer than the longest duration")
        return { type: "role" as const, roleId, defaultSeconds, maxSeconds }
    }
    return (
        <div className="role-section">
            <section className="panel" aria-labelledby="temporary-grants">
                <h2 id="temporary-grants">Active temporary roles</h2>
                <p className="muted">
                    Staff with Manage roles give a role for a set time here or in chat with !temprole add @member @role
                    7d, and renew, shorten or end it with !temprole set and remove. NeonFlux removes each role when its
                    time ends
                </p>
                {data.grants.length ? (
                    <div className="role-section">
                        {data.grants.map((grant) => (
                            <details key={grant.grantId}>
                                <summary>
                                    {`Member ${grant.userId}: ${roleName(grant.roleId)}, `}
                                    {grant.problem ? (
                                        // NeonFlux tries a grant again only once it has ended, except one that waits for its member
                                        <strong>
                                            {grant.endsAt > now && grant.problem === "waiting"
                                                ? `ends ${localTime(grant.endsAt)}. ${problems.waiting}`
                                                : grant.endsAt > now
                                                  ? `ends ${localTime(grant.endsAt)} and needs attention. ${problems[grant.problem]}`
                                                  : `ended ${localTime(grant.endsAt)} and not removed yet. ${problems[grant.problem]}`}
                                        </strong>
                                    ) : (
                                        `ends ${localTime(grant.endsAt)}`
                                    )}
                                </summary>
                                <div className="role-section">
                                    <ConfigForm<"temproles">
                                        {...common}
                                        draftKey={`grant-set:${grant.grantId}`}
                                        title={`Change duration for member ${grant.userId}`}
                                        description={`Replace the remaining time of ${roleName(grant.roleId)} from now. Needs Manage roles and a role ranked above it`}
                                        submitLabel="Change duration"
                                        resetAfterApplied
                                        snapshot={{ revision, values: { duration: "" }, context: grant.endsAt }}
                                        operation={(values) => ({
                                            type: "set",
                                            userId: grant.userId,
                                            roleId: grant.roleId,
                                            durationSeconds: durationValue(
                                                values.duration,
                                                TEMPORARY_ROLE_MIN_SECONDS,
                                                TEMPORARY_ROLE_MAX_SECONDS,
                                                "duration",
                                                { rangeText: "from 1 minute to 100 years" },
                                            ),
                                        })}
                                        fields={(values, edit, disabled) => (
                                            <>
                                                <label>
                                                    New duration
                                                    <input
                                                        required
                                                        maxLength={16}
                                                        value={String(values.duration)}
                                                        disabled={disabled}
                                                        onChange={(event) => edit("duration", event.target.value)}
                                                    />
                                                    <span className="field-help">
                                                        Use s, m, h, d or w, such as 30m, 12h, 7d or 2w, from 1 minute
                                                        to 100 years
                                                    </span>
                                                </label>
                                                <span className="field-help" role="status">
                                                    {removalTime(values.duration, grant.roleId, true)}
                                                </span>
                                            </>
                                        )}
                                    />
                                    <ConfigForm<"temproles">
                                        {...common}
                                        draftKey={`grant-remove:${grant.grantId}`}
                                        title={`Remove ${roleName(grant.roleId)} from member ${grant.userId}`}
                                        description="End this temporary role grant early and remove the role from the member. Needs Manage roles and a role ranked above it"
                                        submitLabel="Remove grant"
                                        submitUnchanged
                                        snapshot={{ revision, values: {}, context: grant.endsAt }}
                                        operation={() => ({
                                            type: "remove",
                                            userId: grant.userId,
                                            roleId: grant.roleId,
                                        })}
                                        fields={() => null}
                                    />
                                </div>
                            </details>
                        ))}
                    </div>
                ) : (
                    <p>No temporary roles are active</p>
                )}
                {data.more && (
                    <p className="muted">Showing the 100 that end first. !temprole list pages through all of them</p>
                )}
            </section>
            <ConfigForm<"temproles">
                {...common}
                title="Grant temporary role"
                description="Give a role to a member for a set time. Leave duration empty to use the role's configured default duration. Needs Manage roles and a role ranked above the target role"
                submitLabel="Grant temporary role"
                resetAfterApplied
                snapshot={{ revision, values: { userId: "", roleId: "[]", duration: "" } }}
                operation={(values) => {
                    const userId = idValue(values.userId, "member ID")
                    const [roleId] = idsValue(values.roleId, 1, "role")
                    if (!roleId) throw new FormInputError("Choose a role")
                    const durationSeconds = temporaryDuration(values.duration, "duration")
                    return {
                        type: "add",
                        userId,
                        roleId,
                        ...(durationSeconds !== null ? { durationSeconds } : {}),
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <label>
                            Member ID
                            <input
                                required
                                inputMode="numeric"
                                maxLength={19}
                                value={String(values.userId)}
                                disabled={disabled}
                                onChange={(event) => edit("userId", event.target.value)}
                            />
                        </label>
                        <SearchPicker
                            {...picks}
                            label="Grant role"
                            options={roles}
                            value={JSON.parse(String(values.roleId)) as string[]}
                            disabled={disabled}
                            onChange={(next) => edit("roleId", JSON.stringify(next))}
                        />
                        <label>
                            Grant duration (optional)
                            <input
                                maxLength={16}
                                value={String(values.duration)}
                                disabled={disabled}
                                onChange={(event) => edit("duration", event.target.value)}
                            />
                            <span className="field-help">
                                Use s, m, h, d or w, such as 30m, 12h, 7d or 2w, from 1 minute to 100 years
                            </span>
                        </label>
                        <span className="field-help" role="status">
                            {removalTime(values.duration, (JSON.parse(String(values.roleId)) as string[])[0])}
                        </span>
                    </>
                )}
            />
            {data.settings.roles.map((row) => {
                const { card } = rowCard(common, props.removedDefinitions, `role:${row.roleId}`)
                return (
                    <details key={row.roleId}>
                        <summary>{`${roleName(row.roleId)}: Default ${durationText(row.defaultSeconds) || "none"}, longest ${durationText(row.maxSeconds) || "none"}`}</summary>
                        <div className="role-section">
                            <ConfigForm<"temproles">
                                {...card}
                                draftKey={`role:${row.roleId}`}
                                title={`Defaults for ${roleName(row.roleId)}`}
                                description="Clearing both durations removes this role's defaults"
                                snapshot={{
                                    revision,
                                    values: {
                                        defaultSeconds: durationText(row.defaultSeconds),
                                        maxSeconds: durationText(row.maxSeconds),
                                    },
                                }}
                                operation={operation(row.roleId)}
                                fields={fields}
                            />
                        </div>
                    </details>
                )
            })}
            <ConfigForm<"temproles">
                {...common}
                title="Add role defaults"
                description={`Give a role a default duration, a longest duration or both. ${savedRows(data.settings.roles, props.removedDefinitions, (row) => `role:${row.roleId}`).length} of ${TEMPORARY_ROLE_DEFAULTS} roles have defaults`}
                submitLabel="Save defaults"
                snapshot={{ revision, values: { roleId: "[]", defaultSeconds: "", maxSeconds: "" } }}
                operation={(values) => {
                    const [roleId] = idsValue(values.roleId, 1, "role")
                    if (!roleId) throw new FormInputError("Choose a role")
                    return operation(roleId)(values)
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <SearchPicker
                            {...picks}
                            label="Role"
                            options={roles}
                            value={JSON.parse(String(values.roleId)) as string[]}
                            disabled={disabled}
                            onChange={(next) => edit("roleId", JSON.stringify(next))}
                        />
                        {fields(values, edit, disabled)}
                    </>
                )}
            />
        </div>
    )
}
