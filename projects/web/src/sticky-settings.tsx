import {
    STICKY_DEFAULT_INTERVAL,
    STICKY_LIMIT,
    STICKY_MAX_INTERVAL,
    STICKY_MIN_INTERVAL,
} from "@neonflux/contracts/sticky"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { confirmValue, numberValue } from "./configuration-values"
import { MessageBuilder } from "./message-builder"
import { Item, Items } from "./page-parts"
import { Adder, channelName, NumberAmount, DraftFold, Gone, Mark } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"

const problems = {
    channel:
        "The channel is gone or NeonFlux may not see it. If it still exists, give NeonFlux View channel there, then save to start it again",
    permission:
        "NeonFlux cannot post in the channel. Give it View channel and Send messages there, then save to start it again",
}
function contentValue(value: string | boolean | undefined) {
    const text = typeof value === "string" ? value : ""
    if (!text.trim() || text.length > 2000) throw new FormInputError("Write a text of 1 to 2000 characters")
    return text
}
const intervalValue = (value: string | boolean | undefined) =>
    numberValue(value, STICKY_MIN_INTERVAL, STICKY_MAX_INTERVAL, "a number of seconds")
const intervals = [
    { value: String(STICKY_DEFAULT_INTERVAL), label: "30 seconds" },
    { value: "60", label: "1 minute" },
    { value: "300", label: "5 minutes" },
    { value: "900", label: "15 minutes" },
]

const intervalWords = (value: string) =>
    intervals.find((interval) => interval.value === value)?.label ?? `${value} seconds`

export function StickySettings(props: ConfigSectionProps<"sticky">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const nameOf = (id: string) => channelName(props.catalog, id)
    const fields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
        channelId: string,
    ) => (
        <>
            <MessageBuilder
                profile="text"
                label="Sticky text"
                value={JSON.stringify({ content: String(values.content) })}
                disabled={disabled}
                onChange={(next) => edit("content", (JSON.parse(next) as { content: string }).content)}
                channelLabel={channelId ? nameOf(channelId) : undefined}
                names={props.catalog}
                preview={{
                    prompt: { name: "Alex", text: "Hey everyone 👋" },
                    composer: true,
                }}
            />
            <NumberAmount
                label="Move it down at most every"
                field="Seconds"
                value={String(values.intervalSeconds)}
                options={intervals}
                min={STICKY_MIN_INTERVAL}
                max={STICKY_MAX_INTERVAL}
                disabled={disabled}
                onChange={(value) => edit("intervalSeconds", value)}
            />
        </>
    )
    const saved = savedRows(data.stickies, props.removedDefinitions, (sticky) => `sticky:${sticky.channelId}`),
        used = new Set(saved.map((sticky) => sticky.channelId))
    return (
        <div className="role-section">
            {data.stickies.length > 0 && (
                <Items label="Sticky messages">
                    {data.stickies.map((sticky) => {
                        const row = `sticky:${sticky.channelId}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, row),
                            name = nameOf(sticky.channelId)
                        return (
                            <Item
                                key={sticky.channelId}
                                row={row}
                                name={`#${name}`}
                                {...(sticky.problem ? { mark: <Mark tone="setup">Stopped</Mark> } : {})}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        {sticky.problem && !missing && (
                                            <p className="notice">{problems[sticky.problem]}</p>
                                        )}
                                        <ConfigForm<"sticky">
                                            {...card}
                                            embedded
                                            draftKey={row}
                                            title={`Sticky in ${name}`}
                                            description=""
                                            submitUnchanged={Boolean(sticky.problem)}
                                            fieldLabels={{
                                                content: "Sticky text",
                                                intervalSeconds: "Moves down every",
                                            }}
                                            fieldWords={{ intervalSeconds: intervalWords }}
                                            snapshot={{
                                                revision,
                                                values: {
                                                    content: sticky.content,
                                                    intervalSeconds: String(sticky.intervalSeconds),
                                                },
                                            }}
                                            operation={(values) => ({
                                                type: "set",
                                                channelId: sticky.channelId,
                                                content: contentValue(values.content),
                                                intervalSeconds: intervalValue(values.intervalSeconds),
                                            })}
                                            fields={(values, edit, disabled) =>
                                                fields(values, edit, disabled, sticky.channelId)
                                            }
                                        />
                                        <DraftFold summary="Remove">
                                            {() => (
                                                <ConfigForm<"sticky">
                                                    {...card}
                                                    embedded
                                                    draftKey={`sticky-remove:${sticky.channelId}`}
                                                    title={`Remove the sticky in ${name}`}
                                                    description=""
                                                    submitLabel="Remove sticky"
                                                    snapshot={{
                                                        revision,
                                                        values: { confirm: false },
                                                        context: sticky.revision,
                                                    }}
                                                    operation={(values) => {
                                                        confirmValue(values.confirm, "removing this sticky")
                                                        return { type: "remove", channelId: sticky.channelId }
                                                    }}
                                                    fields={(values, edit, disabled) => (
                                                        <label className="confirm-check">
                                                            <input
                                                                type="checkbox"
                                                                checked={Boolean(values.confirm)}
                                                                disabled={disabled}
                                                                onChange={(event) =>
                                                                    edit("confirm", event.target.checked)
                                                                }
                                                            />
                                                            Remove it and delete it from the channel
                                                        </label>
                                                    )}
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
            {saved.length < STICKY_LIMIT ? (
                <Adder
                    label="New sticky message"
                    draftKey="Add sticky message"
                    made={saved.length}
                    open={!data.stickies.length}
                >
                    <ConfigForm<"sticky">
                        {...common}
                        embedded
                        title="Add sticky message"
                        description=""
                        submitLabel="Add sticky"
                        snapshot={{
                            revision,
                            values: { channelId: "", content: "", intervalSeconds: String(STICKY_DEFAULT_INTERVAL) },
                        }}
                        operation={(values) => {
                            const channelId = typeof values.channelId === "string" ? values.channelId : ""
                            if (!channelId) throw new FormInputError("Choose a channel")
                            if (used.has(channelId))
                                throw new FormInputError("This channel already has a sticky message. Change it above")
                            return {
                                type: "set",
                                channelId,
                                content: contentValue(values.content),
                                intervalSeconds: intervalValue(values.intervalSeconds),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    catalog
                                    label="Channel"
                                    options={publicationChannels(props.catalog)}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.channelId ? [String(values.channelId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                />
                                {fields(values, edit, disabled, String(values.channelId ?? ""))}
                            </>
                        )}
                    />
                </Adder>
            ) : (
                <p className="muted">
                    That is the maximum of {STICKY_LIMIT} sticky messages. Remove one to add another
                </p>
            )}
        </div>
    )
}
