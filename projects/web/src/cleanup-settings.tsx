import { CLEANUP_EXCLUSIONS_PER_LIST } from "@neonflux/contracts/cleanup"
import { publicationChannels } from "./catalog-options"
import { ConfigForm, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { IdList, MemberField } from "./configuration-fields"
import { confirmValue, idValue, numberValue } from "./configuration-values"
import { NewItem } from "./page-parts"
import { DurationField, Guard, Guards, LeftPages, lengthWords, spell, switchField } from "./protect-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

const HOUR = 3600000,
    DAY = 24 * HOUR
/** Why the bot stopped on a channel, which it tries again, or turned its cleanup off */
const stopped: Record<string, string> = {
    authority: "Stopped, because its permissions could not be confirmed",
    history: "Stopped, because the messages could not be read",
    malformed: "Stopped, because the messages could not be saved",
    target: "Stopped, because a message could not be deleted",
    channel: "Turned off, because the channel is gone or NeonFlux may not see it",
}
const ageValue = (values: FormValues) => {
    try {
        return numberValue(values.ageMs, HOUR, 365 * DAY, "age")
    } catch {
        throw new FormInputError("Choose an age from one hour to 365 days")
    }
}
/** The IDs of an exception list. An entry that is not an ID stays in the form to correct */
function exceptionIds(value: string | boolean | undefined, label: string) {
    const ids = (JSON.parse(String(value || "[]")) as string[]).map((id) => idValue(id, label))
    if (ids.length > CLEANUP_EXCLUSIONS_PER_LIST || new Set(ids).size !== ids.length)
        throw new FormInputError(
            `Keep up to ${CLEANUP_EXCLUSIONS_PER_LIST.toLocaleString("en-US")} distinct entries in each list`,
        )
    return ids
}

export function CleanupSettings(props: ConfigSectionProps<"cleanup">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" }
    const channelName = (id: string) => {
        const name = props.catalog?.channels.find((channel) => channel.id === id)?.name
        return name ? `#${name}` : `Channel ${id}`
    }
    const ageFields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
        defaultOwnerId?: string,
    ) => (
        <>
            <DurationField
                label="Delete messages older than"
                value={String(values.ageMs)}
                onChange={(value) => edit("ageMs", value)}
                disabled={disabled}
                min={HOUR}
                max={365 * DAY}
                per={0.001}
                choices={[HOUR, DAY, 7 * DAY, 30 * DAY]}
            />
            <details>
                <summary>More options</summary>
                <MemberField
                    label="Responsible admin"
                    required={!defaultOwnerId}
                    placeholder={defaultOwnerId ? "The server owner" : undefined}
                    value={String(values.ownerId)}
                    disabled={disabled}
                    onChange={(value) => edit("ownerId", value)}
                />
            </details>
        </>
    )
    const labels = { ageMs: "Older than", ownerId: "Responsible admin" },
        words = { ageMs: lengthWords(0.001) }
    return (
        <div className="role-section">
            <ConfigForm<"cleanup">
                {...common}
                power
                title="Cleanup"
                powerWaiting={data.policies.some((policy) => policy.enabled) && "Cleanup is off, so nothing is deleted"}
                snapshot={{ revision, values: { enabled: data.settings.enabled } }}
                operation={(values) => ({
                    type: "module",
                    expectedRevision: data.settings.revision,
                    enabled: Boolean(values.enabled),
                })}
                fields={switchField("enabled", "Cleanup")}
            />
            <Guards name="Channels">
                {data.policies.map((policy) => {
                    const { missing, card } = rowCard(common, props.removedDefinitions, policy.channelId),
                        name = channelName(policy.channelId),
                        age = spell(policy.ageMs / 1000),
                        problem = policy.blockedReason
                            ? (stopped[policy.blockedReason] ?? "Stopped because of an error")
                            : undefined
                    return (
                        <Guard
                            key={policy.channelId}
                            row={policy.channelId}
                            name={name}
                            state={
                                !data.settings.enabled || !policy.enabled
                                    ? "off"
                                    : policy.blockedReason
                                      ? "setup"
                                      : "on"
                            }
                            value={`Older than ${age}`}
                        >
                            {() => (
                                <>
                                    {missing && <LeftPages />}
                                    {problem && (
                                        <p className="notice" role="status">
                                            {problem}
                                        </p>
                                    )}
                                    <ConfigForm<"cleanup">
                                        {...card}
                                        key={policy.enabled ? "stop" : "start"}
                                        draftKey={policy.enabled ? "stop" : "start"}
                                        title={policy.enabled ? `Stop cleaning ${name}` : `Start cleaning ${name}`}
                                        submitLabel={policy.enabled ? "Stop cleaning" : "Start cleaning"}
                                        submitUnchanged={policy.enabled}
                                        snapshot={{
                                            revision,
                                            values: policy.enabled ? {} : { confirm: false },
                                            context: [
                                                policy.ageMs,
                                                policy.excludedAuthorIds,
                                                policy.excludedMessageIds,
                                            ],
                                        }}
                                        operation={(values) => {
                                            if (!policy.enabled) confirmValue(values.confirm, "deleting messages")
                                            return {
                                                type: "enable",
                                                channelId: policy.channelId,
                                                expectedRevision: policy.revision,
                                                enabled: !policy.enabled,
                                                ...(policy.enabled ? {} : { confirm: true }),
                                            }
                                        }}
                                        fields={(values, edit, disabled) =>
                                            policy.enabled ? null : (
                                                <label className="confirm-check">
                                                    <input
                                                        type="checkbox"
                                                        checked={Boolean(values.confirm)}
                                                        disabled={disabled}
                                                        onChange={(event) => edit("confirm", event.target.checked)}
                                                    />
                                                    Delete messages older than {age} in {name} for good, now and from
                                                    now on. Pinned ones stay
                                                </label>
                                            )
                                        }
                                    />
                                    <ConfigForm<"cleanup">
                                        {...card}
                                        title={`How old in ${name}`}
                                        draftKey="age"
                                        fieldLabels={labels}
                                        fieldWords={words}
                                        snapshot={{
                                            revision,
                                            values: { ageMs: String(policy.ageMs), ownerId: policy.ownerId },
                                        }}
                                        operation={(values) => ({
                                            type: "configure",
                                            channelId: policy.channelId,
                                            expectedRevision: policy.revision,
                                            ageMs: ageValue(values),
                                            ownerId: idValue(values.ownerId, "member ID"),
                                        })}
                                        fields={ageFields}
                                    />
                                    <ConfigForm<"cleanup">
                                        {...card}
                                        title={`Exceptions in ${name}`}
                                        draftKey="exceptions"
                                        fieldLabels={{ authors: "Never delete from", messages: "Never delete these" }}
                                        snapshot={{
                                            revision,
                                            values: {
                                                authors: JSON.stringify(policy.excludedAuthorIds),
                                                messages: JSON.stringify(policy.excludedMessageIds),
                                            },
                                        }}
                                        operation={(values) => ({
                                            type: "exclusions",
                                            channelId: policy.channelId,
                                            expectedRevision: policy.revision,
                                            excludedAuthorIds: exceptionIds(values.authors, "member ID"),
                                            excludedMessageIds: exceptionIds(values.messages, "message ID"),
                                        })}
                                        fields={(values, edit, disabled) => (
                                            <div className="field-pair">
                                                <IdList
                                                    label="Never delete from these people"
                                                    value={String(values.authors)}
                                                    onChange={(value) => edit("authors", value)}
                                                    disabled={disabled}
                                                    max={CLEANUP_EXCLUSIONS_PER_LIST}
                                                />
                                                <IdList
                                                    label="Never delete these messages"
                                                    people={false}
                                                    value={String(values.messages)}
                                                    onChange={(value) => edit("messages", value)}
                                                    disabled={disabled}
                                                    max={CLEANUP_EXCLUSIONS_PER_LIST}
                                                />
                                            </div>
                                        )}
                                    />
                                    {!policy.enabled && (
                                        <ConfigForm<"cleanup">
                                            {...card}
                                            title={`Remove ${name} from the list`}
                                            draftKey="remove"
                                            submitUnchanged
                                            snapshot={{ revision, values: {}, context: policy.revision }}
                                            submitLabel="Remove from the list"
                                            operation={() => ({
                                                type: "policy-delete",
                                                channelId: policy.channelId,
                                                expectedRevision: policy.revision,
                                                confirm: true,
                                            })}
                                            fields={() => null}
                                        />
                                    )}
                                </>
                            )}
                        </Guard>
                    )
                })}
                {props.remote.nextCursors?.policies && (
                    <button
                        type="button"
                        className="secondary"
                        disabled={props.loadingPage}
                        onClick={() => props.loadPage?.("policies", props.remote.nextCursors!.policies!)}
                    >
                        Show more channels
                    </button>
                )}
                <NewItem label="Add a channel" draftKey="Clean up a channel" open={!data.policies.length}>
                    <ConfigForm<"cleanup">
                        {...common}
                        title="Clean up a channel"
                        fieldLabels={{ channelId: "Channel", ...labels }}
                        submitLabel="Add channel"
                        resetAfterApplied
                        snapshot={{ revision, values: { channelId: "", ageMs: String(DAY), ownerId: "" } }}
                        operation={(values) => ({
                            type: "configure",
                            channelId: idValue(values.channelId, "channel"),
                            expectedRevision: 0,
                            ageMs: ageValue(values),
                            ownerId: idValue(String(values.ownerId || "").trim() || props.defaultOwnerId, "member ID"),
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    catalog
                                    label="Channel"
                                    options={publicationChannels(props.catalog).filter(
                                        (channel) => !data.policies.some((policy) => policy.channelId === channel.id),
                                    )}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.channelId ? [String(values.channelId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                />
                                {ageFields(values, edit, disabled, props.defaultOwnerId)}
                            </>
                        )}
                    />
                </NewItem>
            </Guards>
        </div>
    )
}
