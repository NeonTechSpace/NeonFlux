import { useState } from "react"
import type { ResponseDefinition, ResponseKind } from "@neonflux/contracts/responses"
import { RESPONSE_SCOPE_CHANNELS, RESPONSE_SCOPE_ROLES } from "@neonflux/contracts/responses"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationPages, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NameField } from "./configuration-fields"
import { freeName, idsValue, nameFrom, nameValue, numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { messageChannels, selectableRoles } from "./catalog-options"
import { MessageBuilder } from "./message-builder"
import { argsPlaceholder, responseMessage, responsePlaceholders, responseReplyMessage } from "./message-content"
import { Item, Items } from "./page-parts"
import { mapMessage } from "./welcome-parts"
import { Adder, channelName, Choices, NumberAmount, PowerForm, roleName, DraftFold, Gone, wordsOf } from "./form-parts"
import type { FieldWords, FormValues } from "./settings-form"

function values(definition?: ResponseDefinition): FormValues {
    return {
        name: definition?.name ?? "",
        content: JSON.stringify(definition ? responseReplyMessage(definition.reply) : { content: "" }),
        triggerMode: definition?.trigger?.mode ?? "contains",
        triggerText: definition?.trigger?.text ?? "",
        channelIds: JSON.stringify(definition?.channelIds ?? []),
        roleIds: JSON.stringify(definition?.roleIds ?? []),
        cooldownSeconds: String(definition?.cooldownSeconds ?? 5),
        priority: String(definition?.priority ?? 0),
    }
}
const argsToken = /\{args(?:\|([^{}]*))?\}/g
/** What a custom command says when nothing is typed after it, or undefined when its answer does not repeat what is typed */
function untypedText(content: string) {
    let found: string | undefined
    mapMessage(JSON.parse(content) as PublishingContent, (text) => {
        for (const match of text.matchAll(argsToken)) found ||= match[1] ?? ""
        return text
    })
    return found
}
const withUntypedText = (content: string, untyped: string) =>
    JSON.stringify(
        mapMessage(JSON.parse(content) as PublishingContent, (text) =>
            text.replace(argsToken, () => (untyped ? `{args|${untyped}}` : "{args}")),
        ),
    )
/** A name for an automatic reply nobody named, made from the words it listens for */
const triggerName = (text: string, taken: readonly string[]) => freeName(nameFrom(text) || "reply", taken)
// A whole definition as the website saves it. Automatic replies carry their trigger and custom commands have none
function saveOperation(
    draft: FormValues,
    kind: ResponseKind,
    type: "definition-create" | "definition-update",
    enabled: boolean,
    taken: readonly string[] = [],
): DashboardConfigurationOperationMap["responses"] {
    const typed = String(draft.name).trim()
    const definition = {
        name: nameValue(
            typed || (kind === "auto" ? triggerName(String(draft.triggerText), taken) : ""),
            kind === "auto" ? "name" : "command name",
        ),
        reply: responseMessage(String(draft.content)),
        enabled,
        channelIds: idsValue(draft.channelIds, RESPONSE_SCOPE_CHANNELS, "channels"),
        roleIds: idsValue(draft.roleIds, RESPONSE_SCOPE_ROLES, "roles"),
        cooldownSeconds: numberValue(draft.cooldownSeconds, 0, 3600, "a number of seconds"),
        priority: numberValue(draft.priority, -100, 100, "a number"),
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
const triggers = [
    { value: "contains", label: "Contains these words" },
    { value: "exact", label: "Is exactly this" },
]
const waits = [
    { value: "0", label: "None" },
    { value: "5", label: "5 seconds" },
    { value: "30", label: "30 seconds" },
    { value: "300", label: "5 minutes" },
]
const orders = [
    { value: "10", label: "This one first" },
    { value: "0", label: "No matter" },
    { value: "-10", label: "This one last" },
]
const labels = {
        name: "Command",
        content: "Message",
        triggerMode: "Answer when a message",
        triggerText: "Words",
        channelIds: "Only these channels",
        roleIds: "Only these roles",
        cooldownSeconds: "Wait before the same member gets it again",
        priority: "When several replies fit",
    },
    words: FieldWords = {
        triggerMode: wordsOf(triggers),
        channelIds: { "[]": "Everywhere" },
        roleIds: { "[]": "Everyone" },
        cooldownSeconds: (value) => wordsOf(waits)[value] ?? `${value} seconds`,
        priority: (value) => wordsOf(orders)[value] ?? `Rank ${value}`,
    }
/** The names or the number of a list, short enough for one line */
const some = (ids: readonly string[], name: (id: string) => string, unit: string) =>
    ids.length > 2 ? `${ids.length} ${unit}` : ids.map(name).join(" and ")

export function ResponseSettings(props: ConfigSectionProps<"responses"> & { kind?: ResponseKind }) {
    const kinds: ResponseKind[] = props.kind ? [props.kind] : ["custom", "auto"]
    return (
        <div className="role-section">
            {kinds.map((kind) => (
                <Responses key={kind} props={props} kind={kind} />
            ))}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
function Responses({ props, kind }: { props: ConfigSectionProps<"responses">; kind: ResponseKind }) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        custom = kind === "custom",
        on = custom ? data.settings.customEnabled : data.settings.autoEnabled,
        rows = data.definitions.filter((definition) => definition.kind === kind),
        saved = savedRows(rows, props.removedDefinitions, (row) => `${kind}:${row.name}`),
        create = custom ? "Create custom command" : "Create autoresponder"
    const title = (definition: ResponseDefinition) =>
        custom ? `${props.prefix ?? "!"}${definition.name}` : `“${definition.trigger?.text ?? definition.name}”`
    return (
        <>
            <PowerForm<"responses">
                section={props}
                title={custom ? "Custom commands" : "Autoresponders"}
                on={on}
                operation={(enabled) => ({ kind, operation: { type: "module", enabled } })}
                waiting={
                    saved.length > 0 &&
                    (custom
                        ? "Custom commands are off, so NeonFlux answers none of these"
                        : "Automatic replies are off, so NeonFlux sends none of these")
                }
            />
            {rows.length > 0 && (
                <Items label={custom ? "Custom commands" : "Automatic replies"}>
                    {rows.map((definition) => {
                        const row = `${kind}:${definition.name}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, row)
                        return (
                            <Item
                                key={definition.name}
                                row={row}
                                name={title(definition)}
                                state={on && definition.enabled ? "on" : "off"}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <ConfigForm<"responses">
                                            {...card}
                                            embedded
                                            title={`Response on: ${definition.name}`}
                                            description=""
                                            snapshot={{ revision, values: { enabled: definition.enabled } }}
                                            operation={(draft) => ({
                                                kind,
                                                operation: {
                                                    type: draft.enabled ? "enable" : "disable",
                                                    name: definition.name,
                                                },
                                            })}
                                            fields={(draft, edit, disabled) => (
                                                <label>
                                                    <input
                                                        type="checkbox"
                                                        checked={Boolean(draft.enabled)}
                                                        disabled={disabled}
                                                        onChange={(event) => edit("enabled", event.target.checked)}
                                                    />
                                                    {custom ? "Members can use it" : "NeonFlux answers"}
                                                </label>
                                            )}
                                        />
                                        <ConfigForm<"responses">
                                            {...card}
                                            embedded
                                            title={`Response: ${definition.name}`}
                                            description=""
                                            fieldLabels={labels}
                                            fieldWords={words}
                                            snapshot={{ revision, values: values(definition) }}
                                            operation={(draft) =>
                                                saveOperation(draft, kind, "definition-update", definition.enabled)
                                            }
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
                                        <DraftFold summary="Delete">
                                            {() => (
                                                <ConfigForm<"responses">
                                                    {...card}
                                                    embedded
                                                    title={`Delete response: ${definition.name}`}
                                                    description=""
                                                    submitUnchanged
                                                    snapshot={{ revision, values: {}, context: definition.updatedAt }}
                                                    submitLabel={`Delete ${title(definition)}`}
                                                    operation={() => ({
                                                        kind,
                                                        operation: { type: "delete", name: definition.name },
                                                    })}
                                                    fields={() => null}
                                                />
                                            )}
                                        </DraftFold>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            <Adder
                label={custom ? "New command" : "New automatic reply"}
                draftKey={create}
                made={saved.length}
                open={!rows.length}
            >
                <ConfigForm<"responses">
                    {...common}
                    embedded
                    title={create}
                    description=""
                    fieldLabels={labels}
                    fieldWords={words}
                    snapshot={{ revision, values: values() }}
                    submitLabel={custom ? "Create command" : "Create reply"}
                    operation={(draft) =>
                        saveOperation(
                            draft,
                            kind,
                            "definition-create",
                            true,
                            data.definitions.map((row) => row.name),
                        )
                    }
                    fields={(draft, edit, disabled) => (
                        <ResponseFields props={props} kind={kind} values={draft} edit={edit} disabled={disabled} />
                    )}
                />
            </Adder>
        </>
    )
}
/** Tells whether a sentence would set off the reply, as the bot decides it */
function TriggerExample({ values, prefix }: { values: FormValues; prefix?: string | undefined }) {
    const [sample, setSample] = useState("")
    const text = sample.trim().toLowerCase(),
        needle = String(values.triggerText).trim().toLowerCase()
    const result = !needle
        ? "Enter the words first"
        : !prefix
          ? "Waiting for the server prefix"
          : sample.trimStart().startsWith(prefix)
            ? "No answer. Messages that start with " + prefix + " are commands"
            : (values.triggerMode === "exact" ? text === needle : text.includes(needle))
              ? "NeonFlux answers this"
              : "No answer to this"
    return (
        <>
            <label>
                Try a sentence
                <input
                    value={sample}
                    placeholder="hey, how do I join?"
                    onChange={(event) => setSample(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault()
                    }}
                />
            </label>
            <p role="status" className="field-help">
                {sample && result}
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
    existing = false,
}: {
    props: ConfigSectionProps<"responses">
    kind: ResponseKind
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    existing?: boolean
}) {
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        custom = kind === "custom",
        prefix = props.prefix ?? "!",
        channels = JSON.parse(String(values.channelIds)) as string[],
        roles = JSON.parse(String(values.roleIds)) as string[],
        name = nameFrom(values.name),
        trigger = String(values.triggerText).trim(),
        untyped = custom ? untypedText(String(values.content)) : undefined
    const asked = custom
        ? name && `${prefix}${name}${untyped !== undefined ? ` ${argsPlaceholder.sample}` : ""}`
        : trigger
    return (
        <>
            {custom && !existing && (
                <NameField
                    label="Command"
                    command={prefix}
                    required
                    placeholder="rules"
                    value={String(values.name)}
                    disabled={disabled}
                    onChange={(value) => edit("name", value)}
                />
            )}
            {!custom && (
                <>
                    <Choices
                        label="Answer when a message"
                        value={String(values.triggerMode)}
                        onChange={(value) => edit("triggerMode", value)}
                        disabled={disabled}
                        options={triggers}
                    />
                    <label>
                        Words
                        <input
                            required
                            maxLength={200}
                            placeholder="how do I join"
                            value={String(values.triggerText)}
                            disabled={disabled}
                            onChange={(event) => edit("triggerText", event.target.value)}
                        />
                    </label>
                </>
            )}
            <MessageBuilder
                profile="response"
                value={String(values.content)}
                disabled={disabled}
                onChange={(content) => edit("content", content)}
                placeholders={custom ? [...responsePlaceholders, argsPlaceholder] : responsePlaceholders}
                names={props.catalog}
                preview={{ ...(asked ? { prompt: { name: "Alex", text: asked } } : {}) }}
            />
            {untyped !== undefined && (
                <label>
                    When nothing is typed after the command, say
                    <input
                        maxLength={200}
                        placeholder={argsPlaceholder.sample}
                        value={untyped}
                        disabled={disabled}
                        onChange={(event) =>
                            edit(
                                "content",
                                withUntypedText(String(values.content), event.target.value.replace(/[{}]/g, "")),
                            )
                        }
                    />
                </label>
            )}
            <details>
                <summary>
                    <span>
                        Where and for whom:{" "}
                        {some(channels, (id) => `#${channelName(props.catalog, id)}`, "channels") || "Everywhere"},{" "}
                        {some(roles, (id) => roleName(props.catalog, id), "roles") || "everyone"}
                    </span>
                </summary>
                <div className="talk-fields">
                    <SearchPicker
                        {...picks}
                        label="Only these channels"
                        options={messageChannels(props.catalog)}
                        multiple
                        value={channels}
                        disabled={disabled}
                        onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
                    />
                    <SearchPicker
                        {...picks}
                        label="Only these roles"
                        options={selectableRoles(props.catalog)}
                        multiple
                        value={roles}
                        disabled={disabled}
                        onChange={(ids) => edit("roleIds", JSON.stringify(ids))}
                    />
                </div>
            </details>
            <details>
                <summary>More options</summary>
                <div className="talk-fields">
                    <NumberAmount
                        label="Wait before the same member gets it again"
                        field="Seconds"
                        value={String(values.cooldownSeconds)}
                        options={waits}
                        onChange={(value) => edit("cooldownSeconds", value)}
                        disabled={disabled}
                        min={0}
                        max={3600}
                    />
                    {!custom && (
                        <>
                            <NumberAmount
                                label="When several replies fit"
                                field="Rank, higher goes first"
                                value={String(values.priority)}
                                options={orders}
                                onChange={(value) => edit("priority", value)}
                                disabled={disabled}
                                min={-100}
                                max={100}
                            />
                            {!existing && (
                                <NameField
                                    label="Name for chat commands"
                                    placeholder={trigger ? triggerName(trigger, []) : "Made from the words"}
                                    value={String(values.name)}
                                    disabled={disabled}
                                    onChange={(value) => edit("name", value)}
                                />
                            )}
                            <TriggerExample values={values} prefix={props.prefix} />
                        </>
                    )}
                </div>
            </details>
        </>
    )
}
