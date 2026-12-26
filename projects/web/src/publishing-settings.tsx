import { useEffect, useRef, useState } from "react"
import { hasDraft, readDraft, rowForm, useDraftScope, useDraftVersion } from "./drafts"
import type { PublishingDraft } from "@neonflux/contracts/publishing"
import type { PublishingKind, PublishingPost } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NameField } from "./configuration-fields"
import { idValue, nameValue } from "./configuration-values"
import { FluxerMessagePreview } from "./fluxer-preview"
import { MessageBuilder } from "./message-builder"
import { excerpt, greetingPlaceholders, templatePlaceholders, validateMessage } from "./message-content"
import { Item, Items } from "./page-parts"
import { SavedMessageSend } from "./saved-message-send"
import { FormInputError } from "./settings-form"
import { Adder, channelName, Mark, DraftFold, Gone, Named, whenText } from "./form-parts"

const kindChoices = [
    { value: "template", label: "Everywhere, also in greetings, tickets and birthdays" },
    { value: "draft", label: "Only for sending and scheduling" },
]
const kindName = (kind: PublishingKind) => (kind === "draft" ? "Draft" : "Template")
type Common = Pick<ConfigSectionProps<"publishing">, "queue" | "connected"> & {
    jobs: ConfigSectionProps<"publishing">["remote"]["jobs"]
}

export function PublishingSettings(props: ConfigSectionProps<"publishing">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common: Common = { queue: props.queue, connected: props.connected, jobs }
    const task = props.greetingTask
    const scope = useDraftScope()
    const [initialKind] = useState(() => {
        const stored = scope && readDraft<{ base?: { values?: { kind?: string } } }>(scope, "Create draft or template")
        return stored?.base?.values?.kind === "draft" ? "draft" : "template"
    })
    const [created, setCreated] = useState<{ name: string; jobId?: string | undefined }>()
    const applied =
        created && (!created.jobId || jobs.some((job) => job.id === created.jobId && job.state === "applied"))
    const selected =
        applied &&
        data.drafts.find(
            (row) =>
                row.kind === "template" &&
                row.name === created.name &&
                !props.removedDefinitions?.includes("template:" + row.name),
        )
    const returnButton = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        if (selected) returnButton.current?.focus()
    }, [Boolean(selected)])
    const create: ConfigSectionProps<"publishing">["queue"] = async (...args) => {
        const [operation] = args
        const result = await props.queue(...args)
        if (
            task &&
            operation.type === "draft-create" &&
            operation.kind === "template" &&
            (result.applied || (result.queued && result.jobId))
        ) {
            setCreated({ name: operation.name, jobId: result.applied ? undefined : result.jobId })
        }
        return result
    }
    const route = task?.route === "welcome" ? "channel welcome" : task?.route === "dm" ? "DM welcome" : "goodbye"
    // Posts of schedules, panels and feeds belong to those pages, so only the ones sent by hand are listed
    const posts = (data.posts ?? []).filter((post) => !post.consumer),
        unsure = posts.filter((post) => knownOutcome(post) === "uncertain").length
    return (
        <div className="role-section">
            {task && (
                <section className="panel" aria-labelledby="greeting-task">
                    <h2 id="greeting-task">{`Message for the ${route}`}</h2>
                    <div className="actions">
                        {selected && (
                            <button
                                type="button"
                                className="button"
                                ref={returnButton}
                                onClick={() =>
                                    props.openGreetingTask?.("greetings", {
                                        route: task.route,
                                        source: { kind: "template", name: selected.name, revision: selected.revision },
                                    })
                                }
                            >
                                Use {selected.name} for the {route}
                            </button>
                        )}
                        {applied && !selected && props.remote.nextCursors?.drafts && (
                            <button
                                type="button"
                                className="secondary"
                                disabled={props.loadingPage}
                                onClick={() => props.loadPage?.("drafts", props.remote.nextCursors?.drafts)}
                            >
                                Load more saved messages
                            </button>
                        )}
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => props.openGreetingTask?.("greetings", { route: task.route })}
                        >
                            Back to {route}
                        </button>
                    </div>
                </section>
            )}
            {data.drafts.length > 0 && (
                <Items label="Saved messages">
                    {data.drafts.map((draft) => (
                        <SavedMessage
                            key={`${draft.kind}:${draft.name}`}
                            props={props}
                            common={common}
                            draft={draft}
                            revision={revision}
                        />
                    ))}
                </Items>
            )}
            <Adder
                made={data.drafts.length}
                label="New message"
                draftKey="Create draft or template"
                open={Boolean(task) || data.drafts.length === 0}
            >
                <ConfigForm<"publishing">
                    {...common}
                    queue={create}
                    embedded
                    title="Create draft or template"
                    description=""
                    snapshot={{
                        revision,
                        values: { name: "", kind: initialKind, content: JSON.stringify({ content: "" }) },
                    }}
                    submitLabel="Create"
                    operation={(values) => ({
                        type: "draft-create",
                        kind: values.kind as PublishingKind,
                        name: nameValue(values.name, "name"),
                        content: validateMessage(
                            JSON.parse(String(values.content)),
                            Boolean(task && values.kind === "template"),
                        ),
                    })}
                    fields={(values, edit, disabled) => (
                        <>
                            <NameField
                                required
                                placeholder="movie-night"
                                label="Name"
                                value={String(values.name)}
                                disabled={disabled}
                                onChange={(name) => edit("name", name)}
                            />
                            <MessageBuilder
                                value={String(values.content)}
                                disabled={disabled}
                                onChange={(content) => edit("content", content)}
                                names={props.catalog}
                                placeholders={
                                    task
                                        ? greetingPlaceholders
                                        : values.kind === "template"
                                          ? templatePlaceholders
                                          : undefined
                                }
                            />
                            <details>
                                <summary>Where it can be used</summary>
                                <ChoiceField
                                    label="Type"
                                    value={String(values.kind)}
                                    onChange={(value) => edit("kind", value)}
                                    disabled={disabled}
                                    options={kindChoices}
                                />
                            </details>
                            {task && values.kind === "draft" && (
                                <p className="notice">Choose Everywhere to use this message in a greeting</p>
                            )}
                        </>
                    )}
                />
            </Adder>
            {posts.length > 0 && (
                <DraftFold
                    summary={
                        unsure ? `Messages already sent, ${unsure} to check` : "Change or forget a message already sent"
                    }
                    rows={posts.map((post) => `post:${post.postNo}`)}
                >
                    {() => (
                        <Items label="Messages already sent">
                            {posts.map((post) => (
                                <SentPost
                                    key={post.postNo}
                                    props={props}
                                    common={common}
                                    post={post}
                                    revision={revision}
                                />
                            ))}
                        </Items>
                    )}
                </DraftFold>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}

interface RowProps {
    props: ConfigSectionProps<"publishing">
    common: Common
    revision: number
}
function SavedMessage({ props, common, draft, revision }: RowProps & { draft: PublishingDraft }) {
    const row = `${draft.kind}:${draft.name}`,
        { missing, card } = rowCard(common, props.removedDefinitions, row),
        title = `${kindName(draft.kind)}: ${draft.name}`,
        clone = `Clone: ${draft.name}`
    const scope = useDraftScope()
    useDraftVersion()
    const connection = props.previewConnection
    return (
        <Item row={row} name={<Named fact={draft.kind === "draft" && "only for sending"}>{draft.name}</Named>}>
            {() => (
                <>
                    <Gone missing={missing} />
                    <ConfigForm<"publishing">
                        {...card}
                        embedded
                        title={title}
                        description=""
                        snapshot={{ revision, values: { content: JSON.stringify(draft.content) } }}
                        operation={(values) => ({
                            type: "draft-set",
                            kind: draft.kind,
                            name: draft.name,
                            expectedRevision: draft.revision,
                            content: validateMessage(JSON.parse(String(values.content)), false),
                        })}
                        fields={(values, edit, disabled) => (
                            <MessageBuilder
                                value={String(values.content)}
                                disabled={disabled}
                                onChange={(content) => edit("content", content)}
                                names={props.catalog}
                                placeholders={draft.kind === "template" ? templatePlaceholders : undefined}
                            />
                        )}
                    />
                    {connection && (
                        <DraftFold summary="Send it now">
                            {() => (
                                <SavedMessageSend
                                    {...connection}
                                    serverId={props.remote.serverId}
                                    connected={card.connected}
                                    catalog={props.catalog}
                                    catalogLoading={Boolean(props.catalogLoading)}
                                    catalogError={Boolean(props.catalogError)}
                                    draft={draft}
                                    unsaved={hasDraft(scope, rowForm(row, title))}
                                />
                            )}
                        </DraftFold>
                    )}
                    <DraftFold summary="Copy or delete" row={row} forms={[clone]}>
                        {() => (
                            <>
                                <ConfigForm<"publishing">
                                    {...card}
                                    embedded
                                    title={clone}
                                    description=""
                                    snapshot={{
                                        revision,
                                        values: { kind: draft.kind, name: "" },
                                        context: draft.revision,
                                    }}
                                    submitLabel="Create copy"
                                    operation={(values) => ({
                                        type: "draft-clone",
                                        kind: draft.kind,
                                        name: draft.name,
                                        expectedRevision: draft.revision,
                                        toKind: values.kind as PublishingKind,
                                        toName: nameValue(values.name, "name"),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <div className="field-pair">
                                            <NameField
                                                required
                                                placeholder="movie-night"
                                                label="Name of the copy"
                                                value={String(values.name)}
                                                disabled={disabled}
                                                onChange={(name) => edit("name", name)}
                                            />
                                            <ChoiceField
                                                label="Where the copy can be used"
                                                value={String(values.kind)}
                                                onChange={(value) => edit("kind", value)}
                                                disabled={disabled}
                                                options={kindChoices}
                                            />
                                        </div>
                                    )}
                                />
                                <ConfigForm<"publishing">
                                    {...card}
                                    embedded
                                    title={`Delete ${draft.kind}: ${draft.name}`}
                                    description=""
                                    submitUnchanged
                                    snapshot={{ revision, values: {}, context: draft.revision }}
                                    submitLabel="Delete"
                                    operation={() => ({
                                        type: "draft-delete",
                                        kind: draft.kind,
                                        name: draft.name,
                                        expectedRevision: draft.revision,
                                    })}
                                    fields={() => null}
                                />
                            </>
                        )}
                    </DraftFold>
                </>
            )}
        </Item>
    )
}

const outcomes: Record<PublishingPost["outcome"], string> = {
    pending: "On its way",
    sent: "Sent",
    failed: "Not sent",
    uncertain: "Not sure whether it was sent",
}
/** What is known of a post. A send without an answer whose message a later check found was sent */
const knownOutcome = (post: PublishingPost) =>
    post.outcome === "uncertain" && post.attempt.resolution ? "sent" : post.outcome
function SentPost({ props, common, post, revision }: RowProps & { post: PublishingPost }) {
    const { missing, card } = rowCard(common, props.removedDefinitions, `post:${post.postNo}`),
        channel = channelName(props.catalog, post.channelId),
        content = post.confirmedContent ?? post.attempt.content,
        outcome = knownOutcome(post),
        settled = outcome === "sent" || outcome === "failed"
    const options = props.remote.data.drafts.map((draft) => ({
        value: JSON.stringify({ kind: draft.kind, name: draft.name, revision: draft.revision }),
        label: draft.name,
    }))
    return (
        <Item
            row={`post:${post.postNo}`}
            name={<Named fact={`in #${channel}`}>{excerpt(content)}</Named>}
            mark={<Mark tone={outcome === "sent" ? "on" : "setup"}>{outcomes[outcome]}</Mark>}
        >
            {() => (
                <>
                    <Gone missing={missing} />
                    <FluxerMessagePreview
                        message={content}
                        channelLabel={channel}
                        timestampLabel={whenText(post.updatedAt)}
                        names={props.catalog}
                        warning=""
                    />
                    {outcome === "sent" && post.messageId && options.length > 0 && (
                        <ConfigForm<"publishing">
                            {...card}
                            embedded
                            draftKey={`post-edit:${post.postNo}`}
                            title={`Edit post #${post.postNo}`}
                            description=""
                            submitLabel="Replace the post"
                            submitUnchanged
                            snapshot={{ revision, values: { source: "" }, context: post.generation }}
                            operation={(values) => {
                                if (!values.source) throw new FormInputError("Choose a saved message")
                                const picked = JSON.parse(String(values.source)) as {
                                    kind: PublishingKind
                                    name: string
                                    revision: number
                                }
                                return {
                                    type: "edit",
                                    kind: picked.kind,
                                    name: picked.name,
                                    expectedRevision: picked.revision,
                                    postNo: post.postNo,
                                    expectedGeneration: post.generation,
                                }
                            }}
                            fields={(values, edit, disabled) => {
                                const current = String(values.source ?? "")
                                return (
                                    <ChoiceField
                                        label="Replace it with a saved message"
                                        value={current}
                                        onChange={(value) => edit("source", value)}
                                        disabled={disabled}
                                        options={[
                                            { value: "", label: "Choose a saved message" },
                                            ...options,
                                            ...(current && !options.some((option) => option.value === current)
                                                ? [{ value: current, label: olderVersion(current) }]
                                                : []),
                                        ]}
                                    />
                                )
                            }}
                        />
                    )}
                    {outcome === "uncertain" && (
                        <ConfigForm<"publishing">
                            {...card}
                            embedded
                            draftKey={`post-resolve:${post.postNo}`}
                            title={`Resolve outcome for post #${post.postNo}`}
                            description=""
                            submitLabel="Save the answer"
                            submitUnchanged
                            snapshot={{
                                revision,
                                values: { outcome: "", messageId: post.messageId ?? "" },
                                context: post.generation,
                            }}
                            operation={(values) => {
                                if (!values.outcome)
                                    throw new FormInputError("Look in the channel first, then choose an answer")
                                const outcome = values.outcome === "sent" ? "sent" : "failed"
                                const messageId = String(values.messageId ?? "").trim()
                                if (outcome === "sent" && !post.messageId && !messageId)
                                    throw new FormInputError("Enter the ID of the message to confirm it was sent")
                                return {
                                    type: "resolve",
                                    postNo: post.postNo,
                                    expectedGeneration: post.generation,
                                    outcome,
                                    ...(outcome === "sent" && messageId
                                        ? { messageId: idValue(messageId, "message ID") }
                                        : {}),
                                }
                            }}
                            fields={(values, edit, disabled) => (
                                <div className="field-pair">
                                    <ChoiceField
                                        label="Is the message in the channel?"
                                        value={String(values.outcome)}
                                        onChange={(value) => edit("outcome", value)}
                                        disabled={disabled}
                                        options={[
                                            ...(values.outcome ? [] : [{ value: "", label: "Choose an answer" }]),
                                            { value: "failed", label: "No, it is not there" },
                                            { value: "sent", label: "Yes, it is there" },
                                        ]}
                                    />
                                    {values.outcome === "sent" && (
                                        <label>
                                            Message ID
                                            <input
                                                inputMode="numeric"
                                                maxLength={19}
                                                required={!post.messageId}
                                                value={String(values.messageId)}
                                                disabled={disabled}
                                                onChange={(event) => edit("messageId", event.target.value)}
                                            />
                                        </label>
                                    )}
                                </div>
                            )}
                        />
                    )}
                    {settled && (
                        <ConfigForm<"publishing">
                            {...card}
                            embedded
                            draftKey={`post-forget:${post.postNo}`}
                            title={`Forget post #${post.postNo}`}
                            description=""
                            submitUnchanged
                            submitLabel="Forget it, keep the message"
                            snapshot={{ revision, values: {}, context: post.generation }}
                            operation={() => ({
                                type: "forget",
                                postNo: post.postNo,
                                expectedGeneration: post.generation,
                            })}
                            fields={() => null}
                        />
                    )}
                </>
            )}
        </Item>
    )
}
/** A chosen message that was saved again since. Its name still tells which one it is */
function olderVersion(source: string) {
    try {
        const { name } = JSON.parse(source) as { name?: unknown }
        if (typeof name === "string" && name) return `${name}, an older version`
    } catch {
        // A stored draft that cannot be read keeps the general name
    }
    return "An older version"
}
