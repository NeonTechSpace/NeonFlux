import { HELPDESK_ANSWER_LIMIT, HELPDESK_FORUM_LIMIT, isHelpDeskAnswerName } from "@neonflux/contracts/helpdesk"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { localTime } from "./time"
import { NumberField } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const HELPDESK_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "fast",
        label: "Fast support",
        summary: "12h reminder · Solved tag · guided greeting",
        values: {
            greeting:
                "Thanks for posting. Share steps, screenshots, or error details to help staff reply faster. Run !solved when finished",
            solvedTag: "Solved",
            nudgeHours: "12",
            autoArchive: true,
        },
    },
    {
        id: "async",
        label: "Async Q&A",
        summary: "48h reminder · Answered tag · calm greeting",
        values: {
            greeting:
                "Thanks for asking. Staff or community members will reply when available. Run !solved once you have an answer",
            solvedTag: "Answered",
            nudgeHours: "48",
            autoArchive: true,
        },
    },
    {
        id: "quiet",
        label: "Quiet forum",
        summary: "No greeting · no reminder · Solved tag",
        values: {
            greeting: "",
            solvedTag: "Solved",
            nudgeHours: "",
            autoArchive: true,
        },
    },
]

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
    const name = typeof value === "string" ? value.trim() : ""
    if (!isHelpDeskAnswerName(name))
        throw new FormInputError(
            "Use an answer name of 1 to 32 lowercase letters, digits, - or _, other than list, set, remove or help",
        )
    return name
}

function reminderExample(hours: FormValues[string] | undefined) {
    if (!hours) return "Reply reminders are off"
    const wait = Number(hours)
    if (!Number.isInteger(wait) || wait < 1 || wait > 168) return "Choose 1 to 168 hours"
    return "If still open and unanswered, one reminder for the author is due " + localTime(Date.now() + wait * 3600000)
}
export function HelpDeskSettings(props: ConfigSectionProps<"helpdesk">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        { settings, answers } = data,
        saved = savedRows(answers, props.removedDefinitions, (answer) => `answer:${answer.name}`)
    const nameOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    const forums = forumChannels(props.catalog).filter((channel) => !settings.forumIds.includes(channel.id))
    const answerFields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <>
            <label>
                Title
                <input
                    required
                    maxLength={100}
                    value={String(values.title)}
                    disabled={disabled}
                    onChange={(event) => edit("title", event.target.value)}
                />
            </label>
            <label>
                Answer text
                <textarea
                    required
                    maxLength={2000}
                    rows={5}
                    value={String(values.content)}
                    disabled={disabled}
                    onChange={(event) => edit("content", event.target.value)}
                />
            </label>
        </>
    )
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Help desk</h2>
                <p className="muted">
                    Greets new forum posts, closes solved ones with !solved, and reminds unanswered authors. Use !answer
                    for saved replies and !escalate to open a ticket
                </p>
            </section>
            {settings.forumIds.map((id) => (
                <ConfigForm<"helpdesk">
                    key={id}
                    {...common}
                    draftKey={`helpdesk-forum:${id}`}
                    title={`Stop serving ${nameOf(id)}`}
                    description="Posts stay. New posts there are no longer greeted or reminded"
                    submitLabel="Remove forum"
                    submitUnchanged
                    snapshot={{ revision, values: {} }}
                    operation={() => ({ type: "forum-remove", channelId: id })}
                    fields={() => null}
                />
            ))}
            {settings.forumIds.length < HELPDESK_FORUM_LIMIT ? (
                <ConfigForm<"helpdesk">
                    {...common}
                    title="Add help desk forum"
                    description="Choose a forum or media channel. NeonFlux needs View channel, Send messages in threads, Read message history and Manage threads there"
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
                            label="Forum"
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
                <section className="panel">
                    <h2>Add help desk forum</h2>
                    <p className="muted">
                        The help desk serves at most {HELPDESK_FORUM_LIMIT} forums. Remove one to add another
                    </p>
                </section>
            )}
            <ConfigForm<"helpdesk">
                {...common}
                draftKey="helpdesk-settings"
                title="Help desk settings"
                description="Leave the greeting or the reminder empty to turn it off"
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
                            ? bounded(values.greeting, 500, "a greeting")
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
                        nudgeHours: nudge ? numberValue(nudge, 1, 168, "a reminder wait in hours") : null,
                        guardChannelId: guard,
                        autoArchive: Boolean(values.autoArchive),
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={HELPDESK_PRESETS}
                            values={values}
                            apply={applyPresetToEdit(edit)}
                            disabled={disabled}
                        />
                        <label>
                            Greeting on new posts
                            <textarea
                                maxLength={500}
                                rows={3}
                                value={String(values.greeting)}
                                disabled={disabled}
                                onChange={(event) => edit("greeting", event.target.value)}
                            />
                        </label>
                        <label>
                            Solved tag
                            <input
                                required
                                maxLength={50}
                                value={String(values.solvedTag)}
                                disabled={disabled}
                                onChange={(event) => edit("solvedTag", event.target.value)}
                            />
                        </label>
                        <p className="field-help">
                            NeonFlux adds this tag to each help desk forum when it has Manage channels and room for
                            another tag. !solved applies it and closes the post
                        </p>
                        <NumberField
                            label="Reply reminder after hours"
                            value={String(values.nudgeHours)}
                            min={1}
                            max={168}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("nudgeHours", value)}
                        />
                        <div className="message-preview">
                            <strong>Sample post just opened · “How do I join a group?”</strong>
                            {values.greeting && <p>{values.greeting}</p>}
                            <p>{reminderExample(values.nudgeHours)}</p>
                            {!settings.forumIds.length && <p>Add a forum above to start serving posts</p>}
                        </div>
                        <SearchPicker
                            catalog
                            label="Thread warnings channel"
                            options={publicationChannels(props.catalog)}
                            loading={props.catalogLoading}
                            allowManual={props.catalogError}
                            value={values.guardChannelId ? [String(values.guardChannelId)] : []}
                            disabled={disabled}
                            onChange={(ids) => edit("guardChannelId", ids[0] ?? "")}
                        />
                        <p className="field-help">
                            Staff are warned there, at most once a day, when the server has 900 of Fluxer's 1000 active
                            threads
                        </p>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.autoArchive)}
                                disabled={disabled}
                                onChange={(event) => edit("autoArchive", event.target.checked)}
                            />
                            Give threads their channel's default auto-archive time
                        </label>
                    </>
                )}
            />
            <section className="panel">
                <h2>Escalate a post to a ticket</h2>
                <p>
                    Enable tickets and a category first. In the post, the owner, an administrator or a support role for
                    that category can run <code>!escalate support</code> (default prefix). Replace support with the
                    category name
                </p>
                {props.openSection && (
                    <button type="button" className="secondary" onClick={() => props.openSection?.("tickets")}>
                        Set up ticket categories
                    </button>
                )}
            </section>
            <section className="panel">
                <h2>Saved answers</h2>
                <p className="muted">
                    Saved answers {saved.length}/{HELPDESK_ANSWER_LIMIT}. Staff post one with !answer &lt;name&gt;
                </p>
            </section>
            {answers.map((answer) => {
                const { card } = rowCard(common, props.removedDefinitions, `answer:${answer.name}`)
                return (
                    <details key={answer.name}>
                        <summary>
                            {answer.name}: {answer.title}
                        </summary>
                        <div className="role-section">
                            <ConfigForm<"helpdesk">
                                {...card}
                                draftKey={`helpdesk-answer:${answer.name}`}
                                title={`Answer ${answer.name}`}
                                description="Saving replaces the title and text"
                                snapshot={{ revision, values: { title: answer.title, content: answer.content } }}
                                operation={(values) => ({
                                    type: "answer-set",
                                    name: answer.name,
                                    title: bounded(values.title, 100, "a title").trim(),
                                    content: bounded(values.content, 2000, "answer text"),
                                })}
                                fields={answerFields}
                            />
                            <ConfigForm<"helpdesk">
                                {...card}
                                draftKey={`helpdesk-answer-remove:${answer.name}`}
                                title={`Remove answer ${answer.name}`}
                                description="Staff can no longer post it"
                                submitLabel="Remove answer"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: answer.updatedAt }}
                                operation={() => ({ type: "answer-remove", name: answer.name })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
            {saved.length < HELPDESK_ANSWER_LIMIT ? (
                <ConfigForm<"helpdesk">
                    {...common}
                    title="Add saved answer"
                    description="Names use lowercase letters, digits, - and _"
                    submitLabel="Save answer"
                    snapshot={{ revision, values: { name: "", title: "", content: "" } }}
                    operation={(values) => {
                        const name = answerName(values.name)
                        if (saved.some((answer) => answer.name === name))
                            throw new FormInputError("An answer has this name. Change it above")
                        return {
                            type: "answer-set",
                            name,
                            title: bounded(values.title, 100, "a title").trim(),
                            content: bounded(values.content, 2000, "answer text"),
                        }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <label>
                                Name
                                <input
                                    required
                                    maxLength={32}
                                    value={String(values.name)}
                                    disabled={disabled}
                                    onChange={(event) => edit("name", event.target.value)}
                                />
                            </label>
                            {answerFields(values, edit, disabled)}
                        </>
                    )}
                />
            ) : (
                <section className="panel">
                    <h2>Add saved answer</h2>
                    <p className="muted">
                        This server has the maximum of {HELPDESK_ANSWER_LIMIT} saved answers. Remove one to add another
                    </p>
                </section>
            )}
        </div>
    )
}
