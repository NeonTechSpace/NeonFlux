import {
    TEMPORARY_ROLE_DEFAULTS,
    TEMPORARY_ROLE_MAX_SECONDS,
    TEMPORARY_ROLE_MIN_SECONDS,
} from "@neonflux/contracts/temporary-roles"
import type { TemporaryRoleProblem } from "@neonflux/contracts/temporary-roles"
import { selectableRoles } from "./catalog-options"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { durationText, durationValue, idValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import { Adder, Fold } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { localTime } from "./time"
import { LengthField, NamedSelect, RoleTag, untilText } from "./welcome-parts"

const range = { rangeText: "from 1 minute to 100 years" }
const optionalLength = (value: string | boolean | undefined, label: string) =>
    durationValue(value, TEMPORARY_ROLE_MIN_SECONDS, TEMPORARY_ROLE_MAX_SECONDS, label, { optional: true, ...range })
const problems: Record<TemporaryRoleProblem, string> = {
    permission: "NeonFlux lacks Manage roles. Give it to the NeonFlux role",
    role: "The role ranks at or above the NeonFlux role or has staff permissions. Move the NeonFlux role above it",
    refused: "Fluxer refused the role change",
    uncertain:
        "Fluxer did not confirm the last role change, so NeonFlux does not repeat it. An Administrator sends !temprole reconcile @member",
    unavailable: "NeonFlux could not read the member or the roles",
    waiting:
        "Waits for the member, who needs to accept the rules, or a timeout, quarantine or the DEFCON level blocks the role. NeonFlux tries again within 10 minutes",
}

export function TemporaryRoleSettings(props: ConfigSectionProps<"temproles">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        now = Date.now()
    const roles = selectableRoles(props.catalog),
        roleOf = (id: string) => props.catalog?.roles.find((role) => role.id === id) ?? { id, name: `Role ${id}` },
        savedLengths = savedRows(data.settings.roles, props.removedDefinitions, (row) => `role:${row.roleId}`)
    /** When the role goes, said in the words of the form that asks */
    function removal(input: FormValues[string] | undefined, roleId?: string, renews = false) {
        const usual = savedLengths.find((row) => row.roleId === roleId)
        let entered: number | null
        try {
            entered = optionalLength(input, "length")
        } catch (error) {
            if (error instanceof FormInputError) return "Write a length such as 12h, 7d or 1d12h"
            throw error
        }
        const seconds = entered ?? (renews ? undefined : usual?.defaultSeconds)
        if (!seconds) return roleId && !renews ? "This role has no usual length, so choose one" : null
        if (usual?.maxSeconds && seconds > usual.maxSeconds)
            return `This role lasts ${durationText(usual.maxSeconds)} at most`
        const ends = localTime(Date.now() + seconds * 1000)
        return entered === null ? `The usual ${durationText(seconds)}, until ${ends}` : `Until ${ends}`
    }
    const picker = (
        label: string,
        values: FormValues,
        edit: (key: string, value: string) => void,
        disabled: boolean,
    ) => (
        <NamedSelect
            label={label}
            placeholder={props.catalogLoading ? "Loading roles…" : "Choose a role"}
            options={roles}
            required
            value={String(values.roleId)}
            disabled={disabled}
            allowManual={props.catalogError}
            onChange={(id) => edit("roleId", id)}
        />
    )
    const lengths = (values: FormValues, edit: (key: string, value: string) => void, disabled: boolean) => (
        <>
            <LengthField
                label="Usually lasts"
                value={String(values.defaultSeconds)}
                disabled={disabled}
                onChange={(value) => edit("defaultSeconds", value)}
            />
            <LengthField
                label="Lasts at most"
                value={String(values.maxSeconds)}
                disabled={disabled}
                onChange={(value) => edit("maxSeconds", value)}
            />
        </>
    )
    const setLengths = (roleId: string) => (values: FormValues) => {
        const defaultSeconds = optionalLength(values.defaultSeconds, "usual length"),
            maxSeconds = optionalLength(values.maxSeconds, "longest length")
        if (defaultSeconds !== null && maxSeconds !== null && defaultSeconds > maxSeconds)
            throw new FormInputError("The usual length is longer than the longest one")
        return { type: "role" as const, roleId, defaultSeconds, maxSeconds }
    }
    const lengthLabels = { roleId: "Role", defaultSeconds: "Usually lasts", maxSeconds: "Lasts at most" }
    return (
        <div className="role-section">
            {data.grants.length > 0 && (
                <Items label="Temporary roles right now">
                    {data.grants.map((grant) => {
                        const role = roleOf(grant.roleId),
                            over = grant.endsAt <= now
                        return (
                            <Item
                                key={grant.grantId}
                                row={`grant:${grant.grantId}`}
                                name={
                                    <span className="grant-name">
                                        <RoleTag role={role} />
                                        <span>{grant.userId}</span>
                                        <span>
                                            {over ? "ended" : "ends"} {untilText(grant.endsAt, now)}
                                        </span>
                                    </span>
                                }
                                about={
                                    grant.problem && (
                                        <strong className="grant-problem">
                                            {over && "The role is not removed yet. "}
                                            {problems[grant.problem]}
                                        </strong>
                                    )
                                }
                            >
                                {() => (
                                    <>
                                        <ConfigForm<"temproles">
                                            {...common}
                                            row={`grant:${grant.grantId}`}
                                            draftKey="set"
                                            title={`${over ? "Ended" : "Ends"} ${localTime(grant.endsAt)}`}
                                            description=""
                                            submitLabel="Start the new time"
                                            resetAfterApplied
                                            fieldLabels={{ duration: "Length" }}
                                            snapshot={{ revision, values: { duration: "" }, context: grant.endsAt }}
                                            operation={(values) => ({
                                                type: "set",
                                                userId: grant.userId,
                                                roleId: grant.roleId,
                                                durationSeconds: durationValue(
                                                    values.duration,
                                                    TEMPORARY_ROLE_MIN_SECONDS,
                                                    TEMPORARY_ROLE_MAX_SECONDS,
                                                    "length",
                                                    range,
                                                ),
                                            })}
                                            fields={(values, edit, disabled) => (
                                                <>
                                                    <LengthField
                                                        label="From now on"
                                                        required
                                                        value={String(values.duration)}
                                                        disabled={disabled}
                                                        onChange={(value) => edit("duration", value)}
                                                    />
                                                    <p className="field-help" role="status">
                                                        {removal(values.duration, grant.roleId, true)}
                                                    </p>
                                                </>
                                            )}
                                        />
                                        <div className="own-heads">
                                            <ConfigForm<"temproles">
                                                {...common}
                                                row={`grant:${grant.grantId}`}
                                                draftKey="remove"
                                                title="Take it back now"
                                                description=""
                                                submitLabel="Remove the role"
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
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {data.more && <p className="field-help">Only the 100 that end first. !temprole list has all of them</p>}
            <Adder
                label="Give a role for a while"
                open={!data.grants.length}
                draftKey="Grant temporary role"
                made={data.grants.length}
            >
                <ConfigForm<"temproles">
                    {...common}
                    title="Grant temporary role"
                    description=""
                    submitLabel="Grant the role"
                    resetAfterApplied
                    snapshot={{ revision, values: { userId: "", roleId: "", duration: "" } }}
                    operation={(values) => {
                        const userId = idValue(values.userId, "member ID")
                        if (!values.roleId) throw new FormInputError("Choose a role")
                        const roleId = idValue(values.roleId, "role"),
                            durationSeconds = optionalLength(values.duration, "length")
                        return { type: "add", userId, roleId, ...(durationSeconds !== null ? { durationSeconds } : {}) }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <div className="field-pair">
                                {picker("Role", values, edit, disabled)}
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
                            </div>
                            <LengthField
                                label="For how long"
                                value={String(values.duration)}
                                disabled={disabled}
                                onChange={(value) => edit("duration", value)}
                            />
                            <p className="field-help" role="status">
                                {removal(values.duration, String(values.roleId) || undefined)}
                            </p>
                        </>
                    )}
                />
            </Adder>
            <Fold summary="Usual lengths" open={savedLengths.length < data.settings.roles.length}>
                {data.settings.roles.length > 0 && (
                    <Items label="Roles with a usual length">
                        {data.settings.roles.map((row) => {
                            const key = `role:${row.roleId}`,
                                { card } = rowCard(common, props.removedDefinitions, key),
                                role = roleOf(row.roleId)
                            return (
                                <Item
                                    key={row.roleId}
                                    row={key}
                                    name={
                                        <span className="grant-name">
                                            <RoleTag role={role} />
                                            {row.defaultSeconds && <span>{durationText(row.defaultSeconds)}</span>}
                                            {row.maxSeconds && <span>at most {durationText(row.maxSeconds)}</span>}
                                        </span>
                                    }
                                >
                                    {() => (
                                        <div className="own-heads">
                                            <ConfigForm<"temproles">
                                                {...card}
                                                draftKey="lengths"
                                                title={`Lengths of ${role.name}`}
                                                description=""
                                                fieldLabels={lengthLabels}
                                                snapshot={{
                                                    revision,
                                                    values: {
                                                        defaultSeconds: durationText(row.defaultSeconds),
                                                        maxSeconds: durationText(row.maxSeconds),
                                                    },
                                                }}
                                                operation={setLengths(row.roleId)}
                                                fields={lengths}
                                            />
                                            <ConfigForm<"temproles">
                                                {...card}
                                                draftKey="forget"
                                                title={`Remove lengths of ${role.name}`}
                                                description=""
                                                submitLabel="Remove from this list"
                                                submitUnchanged
                                                snapshot={{ revision, values: {}, context: row }}
                                                operation={() => ({
                                                    type: "role",
                                                    roleId: row.roleId,
                                                    defaultSeconds: null,
                                                    maxSeconds: null,
                                                })}
                                                fields={() => null}
                                            />
                                        </div>
                                    )}
                                </Item>
                            )
                        })}
                    </Items>
                )}
                {savedLengths.length < TEMPORARY_ROLE_DEFAULTS && (
                    <Adder
                        label="Set a role's usual length"
                        open={!data.settings.roles.length}
                        draftKey="Usual length of a role"
                        made={savedLengths.length}
                    >
                        <ConfigForm<"temproles">
                            {...common}
                            title="Usual length of a role"
                            description=""
                            submitLabel="Add the role"
                            fieldLabels={lengthLabels}
                            snapshot={{ revision, values: { roleId: "", defaultSeconds: "", maxSeconds: "" } }}
                            operation={(values) => {
                                if (!values.roleId) throw new FormInputError("Choose a role")
                                return setLengths(idValue(values.roleId, "role"))(values)
                            }}
                            fields={(values, edit, disabled) => (
                                <>
                                    {picker("Role", values, edit, disabled)}
                                    {lengths(values, edit, disabled)}
                                </>
                            )}
                        />
                    </Adder>
                )}
            </Fold>
        </div>
    )
}
