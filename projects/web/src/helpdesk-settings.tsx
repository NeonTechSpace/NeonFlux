import { HELPDESK_ANSWER_LIMIT, HELPDESK_FORUM_LIMIT, isHelpDeskAnswerName } from "@neonflux/contracts/helpdesk"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NameField } from "./configuration-fields"
import { nameFrom, numberValue } from "./configuration-values"
import { MessageBuilder } from "./message-builder"
import { Item, Items } from "./page-parts"
import { Adder, channelName, NumberAmount, DraftFold, Gone } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"

const exampleGreeting = (prefix: string) =>
    `Thanks for posting. Share what you tried, a screenshot or the error, so others can help faster. Send ${prefix}solved once you have your answer`

/** Forum and media channels, which hold posts */
const forumChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Forum || channel.type === ChannelType.Media) ??
    []
const bounded = (value: string | boolean | undefined, max: number, label: string) => {
    const text = typeof value === "string" ? value : ""
    if (!text.trim() || text.length > max) throw new FormInputError(`Use ${label} with 1 to ${max} characters`)
    return text
}
function answerName(value: string | boolean | undefined) {
    const name = nameFrom(value)
    if (!name) throw new FormInputError("Write a name with letters from a to z or digits")
    if (!isHelpDeskAnswerName(name))
        throw new FormInputError(`${name} is a word the command uses itself. Choose another name`)
    return name
}
type Edit = (key: string, value: string | boolean) => void

/** A text written in the message box, held by its form as plain text */
function TextField({
    label,
    value,
    onChange,
    disabled,
    max,
    preview,
    lead,
    names,
}: {
    label: string
    value: FormValues[string] | undefined
    onChange: (value: string) => void
    disabled: boolean
    max: number
    preview: Parameters<typeof MessageBuilder>[0]["preview"]
    lead?: string | undefined
    names: DashboardCatalog | undefined
}) {
    return (
        <MessageBuilder
            profile="text"
            label={label}
            maxLength={max}
            value={JSON.stringify({ content: String(value ?? "") })}
            disabled={disabled}
            onChange={(next) => onChange((JSON.parse(next) as { content: string }).content)}
            preview={preview}
            lead={lead}
            names={names}
        />
    )
}

export function HelpDeskSettings(props: ConfigSectionProps<"helpdesk">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        { settings, answers } = data,
        prefix = props.prefix ?? "!",
        saved = savedRows(answers, props.removedDefinitions, (answer) => `answer:${answer.name}`)
    const forums = forumChannels(props.catalog).filter((channel) => !settings.forumIds.includes(channel.id))
    const answerFields = (name: string) => (values: FormValues, edit: Edit, disabled: boolean) => (
        <>
            <label>
                Title
                <input
                    required
                    maxLength={100}
                    placeholder="Where to find your log file"
                    value={String(values.title)}
                    disabled={disabled}
                    onChange={(event) => edit("title", event.target.value)}
                />
            </label>
            <TextField
                label="Answer text"
                max={2000}
                value={values.content}
                disabled={disabled}
                onChange={(value) => edit("content", value)}
                names={props.catalog}
                lead={values.title ? `**${String(values.title).trim()}**` : undefined}
                preview={{ ...(name ? { prompt: { name: "Robin", text: `${prefix}answer ${name}` } } : {}) }}
            />
        </>
    )
    return (
        <div className="role-section">
            <section className="panel talk-sheet" aria-labelledby="helpdesk-forums">
                <h2 id="helpdesk-forums">Forums NeonFlux looks after</h2>
                {settings.forumIds.length > 0 && (
                    <ul className="talk-rows">
                        {settings.forumIds.map((id) => (
                            <li key={id}>
                                <strong>#{channelName(props.catalog, id)}</strong>
                                <ConfigForm<"helpdesk">
                                    {...common}
                                    embedded
                                    draftKey={`helpdesk-forum:${id}`}
                                    title={`Stop serving ${channelName(props.catalog, id)}`}
                                    description=""
                                    submitLabel="Remove"
                                    submitUnchanged
                                    snapshot={{ revision, values: {} }}
                                    operation={() => ({ type: "forum-remove", channelId: id })}
                                    fields={() => null}
                                />
                            </li>
                        ))}
                    </ul>
                )}
                {settings.forumIds.length < HELPDESK_FORUM_LIMIT ? (
                    <ConfigForm<"helpdesk">
                        {...common}
                        embedded
                        title="Add help desk forum"
                        description=""
                        submitLabel="Add forum"
                        snapshot={{ revision, values: { channelId: "" } }}
                        operation={(values) => {
                            const channelId = typeof values.channelId === "string" ? values.channelId : ""
                            if (!channelId) throw new FormInputError("Choose a forum")
                            return { type: "forum-add", channelId }
                        }}
                        fields={(values, edit, disabled) => (
                            <SearchPicker
                                catalog
                                label={settings.forumIds.length ? "Another forum" : "Forum"}
                                options={forums}
                                loading={props.catalogLoading}
                                allowManual
                                value={values.channelId ? [String(values.channelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            />
                        )}
                    />
                ) : (
                    <p className="muted">
                        That is the maximum of {HELPDESK_FORUM_LIMIT} forums. Remove one to add another
                    </p>
                )}
            </section>
            <section className="panel talk-sheet" aria-labelledby="helpdesk-posts">
                <h2 id="helpdesk-posts">In every new post</h2>
                <ConfigForm<"helpdesk">
                    {...common}
                    embedded
                    draftKey="helpdesk-settings"
                    title="Help desk settings"
                    description=""
                    fieldLabels={{
                        greeting: "First answer",
                        solvedTag: `Tag ${prefix}solved puts on a post`,
                        nudgeHours: "Reminder",
                        guardChannelId: "Warn the team in",
                        autoArchive: "Archive quiet threads",
                    }}
                    fieldWords={{ nudgeHours: (value) => (value ? `After ${value} hours` : "Never") }}
                    snapshot={{
                        revision,
                        values: {
                            greeting: settings.greeting ?? "",
                            solvedTag: settings.solvedTag,
                            nudgeHours: settings.nudgeHours === null ? "" : String(settings.nudgeHours),
                            guardChannelId: settings.guardChannelId ?? "",
                            autoArchive: settings.autoArchive,
                        },
                    }}
                    operation={(values) => {
                        const greeting =
                            typeof values.greeting === "string" && values.greeting.trim()
                                ? bounded(values.greeting, 500, "a first answer")
                                : null
                        const nudge = typeof values.nudgeHours === "string" ? values.nudgeHours.trim() : ""
                        const guard =
                            typeof values.guardChannelId === "string" && values.guardChannelId
                                ? values.guardChannelId
                                : null
                        return {
                            type: "settings",
                            greeting,
                            solvedTag: bounded(values.solvedTag, 50, "a tag name").trim(),
                            nudgeHours: nudge ? numberValue(nudge, 1, 168, "a number of hours") : null,
                            guardChannelId: guard,
                            autoArchive: Boolean(values.autoArchive),
                        }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <TextField
                                label="First answer"
                                max={500}
                                value={values.greeting}
                                disabled={disabled}
                                onChange={(value) => edit("greeting", value)}
                                names={props.catalog}
                                preview={{
                                    prompt: { name: "Alex", text: "How do I join a group?" },
                                }}
                            />
                            {!values.greeting && (
                                <button
                                    type="button"
                                    className="secondary"
                                    disabled={disabled}
                                    onClick={() => edit("greeting", exampleGreeting(prefix))}
                                >
                                    Start with an example
                                </button>
                            )}
                            <NumberAmount
                                label="Remind the author when nobody answered after"
                                field="Hours"
                                value={String(values.nudgeHours)}
                                options={[
                                    { value: "", label: "Never" },
                                    { value: "12", label: "12 hours" },
                                    { value: "24", label: "A day" },
                                    { value: "48", label: "2 days" },
                                ]}
                                min={1}
                                max={168}
                                disabled={disabled}
                                onChange={(value) => edit("nudgeHours", value)}
                            />
                            <details>
                                <summary>More options</summary>
                                <div className="talk-fields">
                                    <label>
                                        Tag {prefix}solved puts on a post
                                        <input
                                            required
                                            maxLength={50}
                                            value={String(values.solvedTag)}
                                            disabled={disabled}
                                            onChange={(event) => edit("solvedTag", event.target.value)}
                                        />
                                    </label>
                                    <SearchPicker
                                        catalog
                                        label="Warn the team at 900 of 1000 open threads"
                                        options={publicationChannels(props.catalog)}
                                        loading={props.catalogLoading}
                                        allowManual={props.catalogError}
                                        value={values.guardChannelId ? [String(values.guardChannelId)] : []}
                                        disabled={disabled}
                                        onChange={(ids) => edit("guardChannelId", ids[0] ?? "")}
                                    />
                                    <label>
                                        <input
                                            type="checkbox"
                                            checked={Boolean(values.autoArchive)}
                                            disabled={disabled}
                                            onChange={(event) => edit("autoArchive", event.target.checked)}
                                        />
                                        Archive quiet threads after their channel's usual time
                                    </label>
                                </div>
                            </details>
                        </>
                    )}
                />
            </section>
            <section className="talk-more" aria-labelledby="ready-answers">
                <h2 id="ready-answers">Ready answers for the team</h2>
                {answers.length > 0 && (
                    <Items label="Ready answers">
                        {answers.map((answer) => {
                            const row = `answer:${answer.name}`,
                                { missing, card } = rowCard(common, props.removedDefinitions, row)
                            return (
                                <Item key={answer.name} row={row} name={`${prefix}answer ${answer.name}`}>
                                    {() => (
                                        <>
                                            <Gone missing={missing} />
                                            <ConfigForm<"helpdesk">
                                                {...card}
                                                embedded
                                                draftKey={`helpdesk-answer:${answer.name}`}
                                                title={`Answer ${answer.name}`}
                                                description=""
                                                fieldLabels={{ content: "Answer text" }}
                                                snapshot={{
                                                    revision,
                                                    values: { title: answer.title, content: answer.content },
                                                }}
                                                operation={(values) => ({
                                                    type: "answer-set",
                                                    name: answer.name,
                                                    title: bounded(values.title, 100, "a title").trim(),
                                                    content: bounded(values.content, 2000, "an answer text"),
                                                })}
                                                fields={answerFields(answer.name)}
                                            />
                                            <DraftFold summary="Remove">
                                                {() => (
                                                    <ConfigForm<"helpdesk">
                                                        {...card}
                                                        embedded
                                                        draftKey={`helpdesk-answer-remove:${answer.name}`}
                                                        title={`Remove answer ${answer.name}`}
                                                        description=""
                                                        submitLabel="Remove answer"
                                                        submitUnchanged
                                                        snapshot={{ revision, values: {}, context: answer.updatedAt }}
                                                        operation={() => ({ type: "answer-remove", name: answer.name })}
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
                {saved.length < HELPDESK_ANSWER_LIMIT ? (
                    <Adder label="New answer" draftKey="Add saved answer" made={saved.length}>
                        <ConfigForm<"helpdesk">
                            {...common}
                            embedded
                            title="Add saved answer"
                            description=""
                            submitLabel="Add answer"
                            snapshot={{ revision, values: { name: "", title: "", content: "" } }}
                            operation={(values) => {
                                const name = answerName(values.name)
                                if (saved.some((answer) => answer.name === name))
                                    throw new FormInputError("An answer has this name. Change it above")
                                return {
                                    type: "answer-set",
                                    name,
                                    title: bounded(values.title, 100, "a title").trim(),
                                    content: bounded(values.content, 2000, "an answer text"),
                                }
                            }}
                            fields={(values, edit, disabled) => (
                                <>
                                    <NameField
                                        label="Command"
                                        command={`${prefix}answer`}
                                        required
                                        placeholder="logs"
                                        value={String(values.name)}
                                        disabled={disabled}
                                        onChange={(value) => edit("name", value)}
                                    />
                                    {answerFields(nameFrom(values.name))(values, edit, disabled)}
                                </>
                            )}
                        />
                    </Adder>
                ) : (
                    <p className="muted">
                        That is the maximum of {HELPDESK_ANSWER_LIMIT} answers. Remove one to add another
                    </p>
                )}
            </section>
        </div>
    )
}
