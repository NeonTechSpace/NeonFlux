import { useState } from "react"
import type { ResponseDefinition, ResponseKind } from "@neonflux/contracts/responses"
import { RESPONSE_SCOPE_CHANNELS, RESPONSE_SCOPE_ROLES } from "@neonflux/contracts/responses"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField } from "./configuration-fields"
import { idsValue, nameValue, numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { messageChannels, selectableRoles } from "./catalog-options"
import { MessageBuilder } from "./message-builder"
import { responseMessage, responseReplyMessage } from "./message-content"
import type { FormValues } from "./settings-form"
function values(definition?: ResponseDefinition): FormValues {
    return {
        name: definition?.name ?? "",
        content: JSON.stringify(definition ? responseReplyMessage(definition.reply) : { content: "" }),
        enabled: definition?.enabled ?? true,
        triggerMode: definition?.trigger?.mode ?? "exact",
        triggerText: definition?.trigger?.text ?? "",
        channelIds: JSON.stringify(definition?.channelIds ?? []),
        roleIds: JSON.stringify(definition?.roleIds ?? []),
        cooldownSeconds: String(definition?.cooldownSeconds ?? 5),
        priority: String(definition?.priority ?? 0),
    }
}
// A whole definition as the website saves it. Autoresponders carry their trigger and custom commands have none
function saveOperation(
    draft: FormValues,
    kind: ResponseKind,
    type: "definition-create" | "definition-update",
): DashboardConfigurationOperationMap["responses"] {
    const definition = {
        name: nameValue(draft.name, "response name"),
        reply: responseMessage(String(draft.content)),
        enabled: Boolean(draft.enabled),
        channelIds: idsValue(draft.channelIds, RESPONSE_SCOPE_CHANNELS, "response channels"),
        roleIds: idsValue(draft.roleIds, RESPONSE_SCOPE_ROLES, "response roles"),
        cooldownSeconds: numberValue(draft.cooldownSeconds, 0, 3600, "cooldown seconds"),
        priority: numberValue(draft.priority, -100, 100, "priority"),
    }
    return kind === "auto"
        ? {
              kind,
              operation: {
                  type,
                  definition: {
                      ...definition,
                      trigger: {
                          mode: draft.triggerMode as "exact" | "contains",
                          text: String(draft.triggerText).trim(),
                      },
                  },
              },
          }
        : { kind, operation: { type, definition } }
}
export function ResponseSettings(props: ConfigSectionProps<"responses"> & { kind?: ResponseKind }) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const kinds: ResponseKind[] = props.kind ? [props.kind] : ["custom", "auto"]
    return (
        <div className="role-section">
            {kinds.map((kind) => (
                <div className="role-section" key={kind}>
                    <ConfigForm<"responses">
                        {...common}
                        title={kind === "custom" ? "Custom commands" : "Autoresponders"}
                        description={
                            kind === "custom"
                                ? "Set up saved replies, limits, and cooldowns. Built-in chat commands stay available"
                                : "Reply automatically when channel messages match your triggers"
                        }
                        snapshot={{
                            revision,
                            values: {
                                enabled: kind === "custom" ? data.settings.customEnabled : data.settings.autoEnabled,
                            },
                        }}
                        operation={(draft) => ({
                            kind,
                            operation: { type: "module", enabled: Boolean(draft.enabled) },
                        })}
                        fields={(draft, edit, disabled) => (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(draft.enabled)}
                                    disabled={disabled}
                                    onChange={(event) => edit("enabled", event.target.checked)}
                                />
                                {kind === "custom" ? "Custom commands enabled" : "Autoresponders enabled"}
                            </label>
                        )}
                    />
                    {data.definitions
                        .filter((definition) => definition.kind === kind)
                        .map((definition) => {
                            const { missing, card } = rowCard(
                                common,
                                props.removedDefinitions,
                                `${kind}:${definition.name}`,
                            )
                            return (
                                <details key={definition.name}>
                                    <summary>
                                        {definition.name}: {definition.enabled ? "Enabled" : "Disabled"}
                                    </summary>
                                    <div className="role-section">
                                        {missing && (
                                            <p className="notice" role="status">
                                                Not in loaded pages. This draft is kept for copying. Load remaining
                                                pages to check whether it moved
                                            </p>
                                        )}
                                        <ConfigForm<"responses">
                                            {...card}
                                            title={`Response: ${definition.name}`}
                                            description="Edit the reply, trigger, and channel or role limits"
                                            snapshot={{ revision, values: values(definition) }}
                                            operation={(draft) => saveOperation(draft, kind, "definition-update")}
                                            fields={(draft, edit, disabled) => (
                                                <ResponseFields
                                                    props={props}
                                                    kind={kind}
                                                    values={draft}
                                                    edit={edit}
                                                    disabled={disabled}
                                                    existing
                                                />
                                            )}
                                        />
                                        <ConfigForm<"responses">
                                            {...card}
                                            title={`Delete response: ${definition.name}`}
                                            description="Delete this response"
                                            submitUnchanged
                                            snapshot={{
                                                revision,
                                                values: {},
                                                context: definition.updatedAt,
                                            }}
                                            submitLabel="Delete response"
                                            operation={() => ({
                                                kind,
                                                operation: { type: "delete", name: definition.name },
                                            })}
                                            fields={() => null}
                                        />
                                    </div>
                                </details>
                            )
                        })}
                    <ConfigForm<"responses">
                        {...common}
                        title={kind === "custom" ? "Create custom command" : "Create autoresponder"}
                        description="Choose a name and write a text or embed reply"
                        snapshot={{ revision, values: values() }}
                        submitLabel="Create response"
                        operation={(draft) => saveOperation(draft, kind, "definition-create")}
                        fields={(draft, edit, disabled) => (
                            <ResponseFields props={props} kind={kind} values={draft} edit={edit} disabled={disabled} />
                        )}
                    />
                </div>
            ))}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
function TriggerExample({ values, prefix }: { values: FormValues; prefix?: string | undefined }) {
    const [sample, setSample] = useState("")
    const text = sample.trim().toLowerCase(),
        needle = String(values.triggerText).trim().toLowerCase()
    const result = !needle
        ? "Enter the trigger first"
        : !prefix
          ? "Waiting for the server prefix"
          : sample.trimStart().startsWith(prefix)
            ? "Commands starting with " + prefix + " skip autoresponders"
            : (values.triggerMode === "exact" ? text === needle : text.includes(needle))
              ? "Trigger matches"
              : values.triggerMode === "exact"
                ? "No match. The whole sentence must match the trigger"
                : "No match. The sentence must contain the trigger"
    return (
        <>
            <label>
                Try a sentence
                <input
                    value={sample}
                    onChange={(event) => setSample(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault()
                    }}
                />
            </label>
            <p role="status" className="field-help">
                {sample && result + ". "}Only the text is checked. Nothing is posted
            </p>
        </>
    )
}
function ResponseFields({
    props,
    kind,
    values,
    edit,
    disabled,
    existing,
}: {
    props: ConfigSectionProps<"responses">
    kind: ResponseKind
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    existing?: boolean
}) {
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    return (
        <>
            {!existing && (
                <label>
                    Response name
                    <input
                        required
                        maxLength={32}
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(event) => edit("name", event.target.value)}
                    />
                </label>
            )}
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.enabled)}
                    disabled={disabled}
                    onChange={(event) => edit("enabled", event.target.checked)}
                />
                Response enabled
            </label>
            {kind === "auto" && (
                <>
                    <ChoiceField
                        label="Trigger match"
                        value={String(values.triggerMode)}
                        onChange={(value) => edit("triggerMode", value)}
                        disabled={disabled}
                        options={[
                            { value: "exact", label: "Exact" },
                            { value: "contains", label: "Contains" },
                        ]}
                    />
                    <label>
                        Trigger text
                        <input
                            required
                            maxLength={200}
                            value={String(values.triggerText)}
                            disabled={disabled}
                            onChange={(event) => edit("triggerText", event.target.value)}
                        />
                    </label>
                    <TriggerExample values={values} prefix={props.prefix} />
                </>
            )}
            {kind === "custom" && (
                <p>
                    Member command{" "}
                    {props.prefix ? (
                        <code>
                            {props.prefix}
                            {String(values.name).trim().toLowerCase() || "hello"} Alex
                        </code>
                    ) : (
                        "Loading server prefix…"
                    )}{" "}
                    · Alex fills {"{args}"}
                </p>
            )}
            <MessageBuilder
                profile="response"
                value={String(values.content)}
                disabled={disabled}
                onChange={(content) => edit("content", content)}
            />
            <p className="field-help">
                Replies support text or a basic embed with title, description and color. Supported placeholders:{" "}
                {"{user.name}, {user.id}, {user.mention}, {channel.id}, {server.id}, {args}"}
            </p>
            <SearchPicker
                {...picks}
                label="Allowed response channels"
                options={messageChannels(props.catalog)}
                multiple
                value={JSON.parse(String(values.channelIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
            />
            <SearchPicker
                {...picks}
                label="Required response roles"
                options={selectableRoles(props.catalog)}
                multiple
                value={JSON.parse(String(values.roleIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("roleIds", JSON.stringify(ids))}
            />
            <p className="field-help">
                Up to {RESPONSE_SCOPE_CHANNELS} channels and {RESPONSE_SCOPE_ROLES} roles, as many as a server can have.
                Paste several IDs or mentions at once. Empty selections allow all channels and roles
            </p>
            <details>
                <summary>
                    Limits · priority {values.priority} · {values.cooldownSeconds}s cooldown
                </summary>
                <NumberField
                    label="Response priority"
                    value={String(values.priority)}
                    onChange={(value) => edit("priority", value)}
                    disabled={disabled}
                    min={-100}
                    max={100}
                />
                <NumberField
                    label="Response cooldown (seconds)"
                    value={String(values.cooldownSeconds)}
                    onChange={(value) => edit("cooldownSeconds", value)}
                    disabled={disabled}
                    min={0}
                    max={3600}
                />
            </details>
        </>
    )
}
