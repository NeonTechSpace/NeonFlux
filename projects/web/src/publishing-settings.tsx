import { useEffect, useRef, useState } from "react"
import { useDraftScope, readDraft } from "./drafts"
import type { PublishingKind } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField } from "./configuration-fields"
import { idValue, nameValue } from "./configuration-values"
import { MessageBuilder } from "./message-builder"
import { validateMessage } from "./message-content"
import { FormInputError } from "./settings-form"
import { localTime } from "./time"

const kindChoices = [
    { value: "draft", label: "Draft" },
    { value: "template", label: "Template" },
]
export function PublishingSettings(props: ConfigSectionProps<"publishing">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const task = props.greetingTask
    const scope = useDraftScope()
    const [initialKind] = useState(() => {
        const stored = scope && readDraft<{ base?: { values?: { kind?: string } } }>(scope, "Create draft or template")
        const kind = stored?.base?.values?.kind
        return kind === "template" || kind === "draft" ? kind : task ? "template" : "draft"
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
    return (
        <div className="role-section">
            {task && (
                <section className="panel">
                    <h2>Template for the {route}</h2>
                    <p>
                        Save a template without posting. Return to preview it in the greeting. Try{" "}
                        {"Welcome {user.name} to {server.name}!"}
                    </p>
                    {selected && (
                        <button
                            type="button"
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
                            disabled={props.loadingPage}
                            onClick={() => props.loadPage?.("drafts", props.remote.nextCursors?.drafts)}
                        >
                            Load more saved templates
                        </button>
                    )}
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => props.openGreetingTask?.("greetings", { route: task.route })}
                    >
                        Back to {route}
                    </button>
                </section>
            )}
            <ConfigForm<"publishing">
                {...common}
                queue={create}
                title="Create draft or template"
                description="Send once with a draft, such as a weekly announcement. Reuse a template in greetings or schedules. Greetings follow edits, while schedules keep their saved version"
                snapshot={{
                    revision,
                    values: { name: "", kind: initialKind, content: JSON.stringify({ content: "" }) },
                }}
                submitLabel="Create"
                operation={(values) => ({
                    type: "draft-create",
                    kind: values.kind as PublishingKind,
                    name: nameValue(values.name, "draft or template name"),
                    content: validateMessage(
                        JSON.parse(String(values.content)),
                        Boolean(task && values.kind === "template"),
                    ),
                })}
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
                        <ChoiceField
                            label="Type"
                            value={String(values.kind)}
                            onChange={(value) => edit("kind", value)}
                            disabled={disabled}
                            options={kindChoices}
                        />
                        {task && values.kind === "draft" && (
                            <p className="field-help">Choose Template to use this message in a greeting</p>
                        )}
                        <MessageBuilder
                            value={String(values.content)}
                            disabled={disabled}
                            onChange={(content) => edit("content", content)}
                        />
                    </>
                )}
            />

            <ConfigForm<"publishing">
                {...common}
                title="Publishing"
                description="Allow sending saved drafts and reusable templates to channels"
                snapshot={{ revision, values: { enabled: data.settings.enabled } }}
                operation={(values) => ({ type: "settings", patch: { enabled: Boolean(values.enabled) } })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Publishing enabled
                    </label>
                )}
            />
            {data.drafts.map((draft) => {
                const { missing, card } = rowCard(common, props.removedDefinitions, `${draft.kind}:${draft.name}`)
                return (
                    <details key={`${draft.kind}:${draft.name}`}>
                        <summary>
                            {draft.name}: {draft.kind === "draft" ? "Draft" : "Template"}, version {draft.revision}
                        </summary>
                        <div className="role-section">
                            {missing && (
                                <p className="notice" role="status">
                                    Not in loaded pages. This draft is kept for copying. Load remaining pages to check
                                    whether it moved
                                </p>
                            )}
                            <ConfigForm<"publishing">
                                {...card}
                                title={`${draft.kind === "draft" ? "Draft" : "Template"}: ${draft.name}`}
                                description="Edit text and embeds below. Saving creates a new version"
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
                                    />
                                )}
                            />
                            <ConfigForm<"publishing">
                                {...card}
                                title={`Clone: ${draft.name}`}
                                description="Copy this saved version to a new draft or template"
                                snapshot={{ revision, values: { kind: draft.kind, name: "" }, context: draft.revision }}
                                submitLabel="Copy saved version"
                                operation={(values) => ({
                                    type: "draft-clone",
                                    kind: draft.kind,
                                    name: draft.name,
                                    expectedRevision: draft.revision,
                                    toKind: values.kind as PublishingKind,
                                    toName: nameValue(values.name, "clone name"),
                                })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <ChoiceField
                                            label="Clone kind"
                                            value={String(values.kind)}
                                            onChange={(value) => edit("kind", value)}
                                            disabled={disabled}
                                            options={kindChoices}
                                        />
                                        <label>
                                            Clone name
                                            <input
                                                required
                                                maxLength={32}
                                                value={String(values.name)}
                                                disabled={disabled}
                                                onChange={(event) => edit("name", event.target.value)}
                                            />
                                        </label>
                                    </>
                                )}
                            />
                            <ConfigForm<"publishing">
                                {...card}
                                title={`Delete ${draft.kind}: ${draft.name}`}
                                description="Delete this draft or template. Schedules and events using it keep their copy"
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
                        </div>
                    </details>
                )
            })}
            {(data.posts?.length ?? 0) > 0 && (
                <section className="panel" aria-labelledby="published-posts-title">
                    <h2 id="published-posts-title">Published posts</h2>
                    <p className="muted">
                        Edit standalone published posts, confirm uncertain posts, or clear finished ones. Posts owned by
                        another feature are managed there
                    </p>
                    <div className="role-section">
                        {(data.posts ?? []).map((post) => {
                            const { missing, card } = rowCard(common, props.removedDefinitions, `post:${post.postNo}`)
                            const channelName =
                                props.catalog?.channels.find((channel) => channel.id === post.channelId)?.name ??
                                `channel ${post.channelId}`
                            const standalone = !post.consumer
                            const settled = post.outcome === "sent" || post.outcome === "failed"
                            const editable = standalone && settled && post.outcome === "sent" && Boolean(post.messageId)
                            const resolvable = standalone && post.outcome === "uncertain"
                            const forgettable = standalone && settled
                            const draftOptions = data.drafts.map((draft) => ({
                                value: JSON.stringify({
                                    kind: draft.kind,
                                    name: draft.name,
                                    revision: draft.revision,
                                }),
                                label: `${draft.name} (${draft.kind}, v${draft.revision})`,
                            }))
                            return (
                                <details key={post.postNo}>
                                    <summary>
                                        Post #{post.postNo} in {channelName}: {post.outcome}
                                        {post.consumer ? `, owned by ${post.consumer.type}` : ""}
                                    </summary>
                                    <div className="role-section">
                                        {missing && (
                                            <p className="notice" role="status">
                                                Not in loaded pages. This draft is kept for copying. Load remaining
                                                pages to check whether it moved
                                            </p>
                                        )}
                                        <p className="muted">
                                            Updated {localTime(post.updatedAt)}
                                            {post.messageId ? `, message ${post.messageId}` : ""}
                                            {post.consumer ? `, managed by ${post.consumer.type}` : ""}
                                        </p>
                                        {editable && draftOptions.length > 0 && (
                                            <ConfigForm<"publishing">
                                                {...card}
                                                draftKey={`post-edit:${post.postNo}`}
                                                title={`Edit post #${post.postNo}`}
                                                description="Replace this published message's content with a saved draft or template. Needs Owner or Administrator"
                                                submitLabel="Edit published post"
                                                resetAfterApplied
                                                snapshot={{
                                                    revision,
                                                    values: { source: "" },
                                                    context: post.generation,
                                                }}
                                                operation={(values) => {
                                                    if (!values.source)
                                                        throw new FormInputError("Choose a draft or template")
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
                                                    const currentSource = String(values.source ?? "")
                                                    const options = [
                                                        { value: "", label: "Choose a draft or template" },
                                                        ...draftOptions,
                                                    ]
                                                    if (
                                                        currentSource &&
                                                        !draftOptions.some((option) => option.value === currentSource)
                                                    ) {
                                                        let fallbackLabel = "Saved selection (superseded version)"
                                                        try {
                                                            const parsed = JSON.parse(currentSource) as {
                                                                kind?: string
                                                                name?: string
                                                                revision?: number
                                                            }
                                                            if (
                                                                parsed.name &&
                                                                parsed.kind &&
                                                                typeof parsed.revision === "number"
                                                            ) {
                                                                fallbackLabel = `${parsed.name} (${parsed.kind}, saved v${parsed.revision}, superseded)`
                                                            }
                                                        } catch {
                                                            // Keep generic fallback label for unreadable draft values
                                                        }
                                                        options.push({ value: currentSource, label: fallbackLabel })
                                                    }
                                                    return (
                                                        <ChoiceField
                                                            label={`Draft or template for post #${post.postNo}`}
                                                            value={currentSource}
                                                            onChange={(value) => edit("source", value)}
                                                            disabled={disabled}
                                                            options={options}
                                                        />
                                                    )
                                                }}
                                            />
                                        )}
                                        {resolvable && (
                                            <ConfigForm<"publishing">
                                                {...card}
                                                draftKey={`post-resolve:${post.postNo}`}
                                                title={`Resolve outcome for post #${post.postNo}`}
                                                description="Confirm whether this unconfirmed post exists in Fluxer. Marking it sent verifies the message directly before recording"
                                                submitLabel="Resolve post"
                                                submitUnchanged
                                                resetAfterApplied
                                                snapshot={{
                                                    revision,
                                                    values: { outcome: "failed", messageId: post.messageId ?? "" },
                                                    context: post.generation,
                                                }}
                                                operation={(values) => {
                                                    const outcome = values.outcome === "sent" ? "sent" : "failed"
                                                    const messageId = String(values.messageId ?? "").trim()
                                                    if (outcome === "sent" && !post.messageId && !messageId)
                                                        throw new FormInputError(
                                                            "Enter the posted message ID to confirm it was sent",
                                                        )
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
                                                    <>
                                                        <ChoiceField
                                                            label={`Outcome for post #${post.postNo}`}
                                                            value={String(values.outcome)}
                                                            onChange={(value) => edit("outcome", value)}
                                                            disabled={disabled}
                                                            options={[
                                                                { value: "failed", label: "Failed (not posted)" },
                                                                { value: "sent", label: "Sent (verify message)" },
                                                            ]}
                                                        />
                                                        {values.outcome === "sent" && (
                                                            <label>
                                                                Posted message ID for post #{post.postNo}
                                                                <input
                                                                    inputMode="numeric"
                                                                    maxLength={19}
                                                                    required={!post.messageId}
                                                                    value={String(values.messageId)}
                                                                    disabled={disabled}
                                                                    onChange={(event) =>
                                                                        edit("messageId", event.target.value)
                                                                    }
                                                                />
                                                            </label>
                                                        )}
                                                    </>
                                                )}
                                            />
                                        )}
                                        {forgettable && (
                                            <ConfigForm<"publishing">
                                                {...card}
                                                draftKey={`post-forget:${post.postNo}`}
                                                title={`Forget post #${post.postNo}`}
                                                description="Stop tracking this published post in NeonFlux. The message in Fluxer is not deleted"
                                                submitUnchanged
                                                submitLabel="Forget post"
                                                snapshot={{ revision, values: {}, context: post.generation }}
                                                operation={() => ({
                                                    type: "forget",
                                                    postNo: post.postNo,
                                                    expectedGeneration: post.generation,
                                                })}
                                                fields={() => null}
                                            />
                                        )}
                                    </div>
                                </details>
                            )
                        })}
                    </div>
                </section>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
