import {
    BOT_RIGHTS,
    RIGHTS_MAX_COUNT,
    RIGHTS_MAX_MINUTES,
    RIGHTS_MIN_MINUTES,
    type BotRight,
} from "@neonflux/contracts/rights"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { MemberField, NumberField } from "./configuration-fields"
import { idValue, numberValue } from "./configuration-values"
import { NewItem } from "./page-parts"
import { Check, DurationField, Guard, Guards, lengthWords, switchField } from "./protect-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"

const rightNames: Record<BotRight, string> = {
    kick: "Kick",
    ban: "Ban and unban",
    timeout: "Time out",
    purge: "Delete many messages",
    slowmode: "Slow mode",
    lock: "Lock channels",
    quarantine: "Quarantine",
    jail: "Jail",
}

export function RightsSettings(props: ConfigSectionProps<"rights">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" }
    const { settings } = data
    const owner = props.catalog?.ownerId !== undefined && props.catalog.ownerId === props.userId
    const roleName = (id: string) => props.catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`
    const roles = props.catalog?.roles.filter((role) => role.id !== props.remote.serverId) ?? []
    const key = (right: BotRight) => `right-${right}`
    return (
        <div className="role-section">
            <ConfigForm<"rights">
                {...common}
                power
                draftKey="module"
                title="Staff rights"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={switchField("enabled", "Staff rights")}
            />
            <Guards
                name="What each role may do through NeonFlux"
                note={owner ? undefined : "Only the server owner can give rights. Administrators can take them back"}
            >
                {settings.grants.map((grant) => (
                    <Guard
                        key={grant.roleId}
                        name={roleName(grant.roleId)}
                        value={`${rightNames[grant.rights[0]!]}${grant.rights.length > 1 ? ` and ${grant.rights.length - 1} more` : ""}`}
                    >
                        <div className="guard-checks guard-rights">
                            {BOT_RIGHTS.map((right) => {
                                const label = `${roleName(grant.roleId)}: ${rightNames[right]}`
                                return (
                                    <ConfigForm<"rights">
                                        {...common}
                                        key={right}
                                        draftKey={`${grant.roleId}-${right}`}
                                        title={label}
                                        snapshot={{ revision, values: { [right]: grant.rights.includes(right) } }}
                                        operation={(values) => ({
                                            type: values[right] ? "grant" : "revoke",
                                            roleId: grant.roleId,
                                            rights: [right],
                                        })}
                                        fields={(values, edit, disabled) => (
                                            <Check
                                                label={rightNames[right]}
                                                checked={Boolean(values[right])}
                                                disabled={disabled || (!owner && !grant.rights.includes(right))}
                                                onChange={(checked) => edit(right, checked)}
                                            />
                                        )}
                                    />
                                )
                            })}
                        </div>
                        <ConfigForm<"rights">
                            {...common}
                            draftKey={`revoke-${grant.roleId}`}
                            title={`Revoke from ${roleName(grant.roleId)}`}
                            submitLabel="Revoke everything"
                            submitUnchanged
                            snapshot={{ revision, values: {}, context: grant.rights.join(",") }}
                            operation={() => ({ type: "revoke", roleId: grant.roleId })}
                            fields={() => null}
                        />
                    </Guard>
                ))}
                <NewItem label="Give a role rights" draftKey="grant" open={!settings.grants.length}>
                    <ConfigForm<"rights">
                        {...common}
                        draftKey="grant"
                        title="Grant rights to a role"
                        submitLabel="Grant rights"
                        fieldLabels={{
                            roleId: "Role",
                            ...Object.fromEntries(BOT_RIGHTS.map((right) => [key(right), rightNames[right]])),
                        }}
                        snapshot={{
                            revision,
                            values: {
                                roleId: "",
                                ...Object.fromEntries(BOT_RIGHTS.map((right) => [key(right), false])),
                            },
                        }}
                        operation={(values) => {
                            const rights = BOT_RIGHTS.filter((right) => values[key(right)])
                            if (!values.roleId || !rights.length)
                                throw new FormInputError("Choose a role and at least one right")
                            return { type: "grant", roleId: String(values.roleId), rights }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    catalog
                                    label="Staff role"
                                    options={roles}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.roleId ? [String(values.roleId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("roleId", ids[0] ?? "")}
                                />
                                <div className="guard-checks guard-rights">
                                    {BOT_RIGHTS.map((right) => (
                                        <Check
                                            key={right}
                                            label={rightNames[right]}
                                            checked={Boolean(values[key(right)])}
                                            disabled={disabled}
                                            onChange={(checked) => edit(key(right), checked)}
                                        />
                                    ))}
                                </div>
                            </>
                        )}
                    />
                </NewItem>
            </Guards>

            <Guards
                name="Going over a limit takes all rights away"
                note={owner ? undefined : "Only the server owner can change this"}
                tone={data.suspendedCount ? "warn" : undefined}
            >
                <Guard name="Limits for each person">
                    <div className="guard-grid">
                        {BOT_RIGHTS.map((right) => (
                            <ConfigForm<"rights">
                                {...common}
                                key={right}
                                draftKey={`limit-${right}`}
                                title={`Limit: ${rightNames[right]}`}
                                fieldLabels={{ count: "At most", minutes: "Within" }}
                                fieldWords={{ minutes: lengthWords(60) }}
                                snapshot={{
                                    revision,
                                    values: {
                                        count: String(settings.limits[right].count),
                                        minutes: String(settings.limits[right].minutes),
                                    },
                                }}
                                operation={(values) => ({
                                    type: "limit",
                                    right,
                                    count: numberValue(values.count, 1, RIGHTS_MAX_COUNT, "the count"),
                                    minutes: numberValue(
                                        values.minutes,
                                        RIGHTS_MIN_MINUTES,
                                        RIGHTS_MAX_MINUTES,
                                        "the minutes",
                                    ),
                                })}
                                fields={(values, edit, disabled) => (
                                    <div className="field-pair">
                                        <NumberField
                                            label={rightNames[right]}
                                            value={String(values.count)}
                                            min={1}
                                            max={RIGHTS_MAX_COUNT}
                                            disabled={disabled}
                                            onChange={(value) => edit("count", value)}
                                        />
                                        <DurationField
                                            label="Within"
                                            value={String(values.minutes)}
                                            min={RIGHTS_MIN_MINUTES}
                                            max={RIGHTS_MAX_MINUTES}
                                            per={60}
                                            choices={[5, 10, 30, 60, 1440]}
                                            disabled={disabled}
                                            onChange={(value) => edit("minutes", value)}
                                        />
                                    </div>
                                )}
                            />
                        ))}
                    </div>
                </Guard>
                <Guard name="Suspended staff" value={data.suspendedCount || "Nobody"} warn={data.suspendedCount > 0}>
                    <ConfigForm<"rights">
                        {...common}
                        draftKey="clear"
                        title="Give someone their rights back"
                        submitLabel="Give rights back"
                        snapshot={{ revision, values: { userId: "" } }}
                        operation={(values) => ({ type: "clear", userId: idValue(values.userId, "member ID") })}
                        fields={(values, edit, disabled) => (
                            <MemberField
                                placeholder={`From ${props.prefix ?? "!"}mod rights status`}
                                value={String(values.userId ?? "")}
                                disabled={disabled}
                                onChange={(value) => edit("userId", value)}
                            />
                        )}
                    />
                </Guard>
            </Guards>
        </div>
    )
}
