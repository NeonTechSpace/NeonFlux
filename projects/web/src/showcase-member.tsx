import type { ConvexReactClient } from "convex/react"
import { useEffect, useState } from "react"
import type { JSX } from "react"
import {
    SHOWCASE_TAGS,
    showcasePicture,
    type Showcase,
    type ShowcaseChannel,
    type ShowcaseContent,
    type ShowcaseChange,
} from "@neonflux/contracts/showcases"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { MemberRequests, Refused, useRequests, waits } from "./member-requests"
import { AskFirst, Mark, Picks, plural, Posted, shortTime, Split } from "./form-parts"
import { hasDraft, useStoredDraft, useTextScope } from "./drafts"

const statusMarks: Record<Showcase["status"], JSX.Element> = {
    posting: <Mark tone="setup">Being posted</Mark>,
    posted: <Mark tone="on">Posted</Mark>,
    unconfirmed: <Mark tone="setup">Not confirmed by Fluxer. Staff can check it</Mark>,
    failed: <Mark tone="off">Not posted</Mark>,
}
/** Links typed one per line, as the backend expects them */
export const linkLines = (value: string) =>
    value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)

/** What someone writes for a showcase, with the tags they chose where the channel offers any */
type Written = ShowcaseContent & { tagIds?: string[] }
/** The stored name of what someone wrote for a showcase, or for a new one */
const draftOf = (showcaseNo?: number) => `showcase:${showcaseNo ?? "new"}`
/** What a request is about: One showcase, or a new one */
const kind = (operation: ShowcaseChange) => (operation.type === "create" ? "new" : String(operation.showcaseNo))
function ShowcaseForm({
    initial,
    showcaseNo,
    channel,
    submitLabel,
    disabled,
    onSubmit,
    onCancel,
}: {
    initial: Written
    /** The channel it goes to or stands in, once the bot looked at it */
    channel: ShowcaseChannel | undefined
    showcaseNo?: number | undefined
    submitLabel: string
    disabled: boolean
    /** Resolves to whether the bot has it now, so the written text need not be kept anymore */
    onSubmit: (content: Written) => Promise<boolean>
    onCancel?: () => void
}) {
    const [start] = useState({
        title: initial.title,
        text: initial.text,
        links: initial.links.join("\n"),
        tags: initial.tagIds?.join(" ") ?? "",
    })
    const draft = useStoredDraft(draftOf(showcaseNo), start, "Showcase"),
        // A draft from before there were tags has none
        { title, text, links, tags } = { ...start, ...draft.value },
        picture = showcasePicture(linkLines(links))
    const offered = channel?.forum ? channel.tags : [],
        chosen = offered.filter((tag) => tags.split(" ").includes(tag.id)).map((tag) => tag.id),
        missesTag = offered.length > 0 && channel?.tagRequired === true && !chosen.length
    const described = text.trim() || "What it is and how you made it",
        shownLinks = linkLines(links).filter((link) => link !== picture),
        image = picture ? { image: { url: picture } } : {}
    const change = (patch: Partial<typeof start>) => {
        const next = { ...draft.value, ...patch }
        if (JSON.stringify(next) === JSON.stringify(start)) draft.clear()
        else draft.set(next)
    }
    return (
        <form
            className="role-section"
            onSubmit={(event) => {
                event.preventDefault()
                if (disabled || missesTag || linkLines(links).length > 3) return
                void onSubmit({
                    title: title.trim(),
                    text: text.trim(),
                    links: linkLines(links),
                    ...(offered.length ? { tagIds: chosen } : {}),
                }).then((sent) => {
                    if (sent) draft.forget()
                })
            }}
        >
            <Split
                preview={
                    <Posted
                        message={
                            channel?.forum
                                ? {
                                      content: [
                                          `**${title.trim() || "Your project"}**`,
                                          described,
                                          ...shownLinks,
                                          "-# By you",
                                      ].join("\n\n"),
                                      ...(picture ? { embed: image } : {}),
                                  }
                                : {
                                      content: "",
                                      embed: {
                                          author: { name: "You" },
                                          title: title.trim() || "Your project",
                                          description: [described, ...shownLinks].join("\n\n"),
                                          ...image,
                                      },
                                  }
                        }
                    />
                }
            >
                <label>
                    Title
                    <input
                        required
                        maxLength={100}
                        value={title}
                        disabled={disabled}
                        onChange={(event) => change({ title: event.target.value })}
                    />
                </label>
                <label>
                    Text
                    <textarea
                        required
                        maxLength={1000}
                        rows={5}
                        value={text}
                        disabled={disabled}
                        onChange={(event) => change({ text: event.target.value })}
                    />
                </label>
                <label>
                    Links, one per line
                    <textarea
                        rows={3}
                        placeholder={"https://example.org/picture.png\nhttps://example.org/project"}
                        value={links}
                        disabled={disabled}
                        onChange={(event) => change({ links: event.target.value })}
                    />
                    {linkLines(links).length > 3 && <span className="field-help error-text">Three links fit</span>}
                </label>
                {offered.length > 0 && (
                    <Picks
                        label={channel?.tagRequired ? "Tags, at least one" : "Tags"}
                        values={chosen}
                        options={offered.map((tag) => ({ value: tag.id, label: tag.name }))}
                        disabled={disabled}
                        onChange={(id, on) =>
                            change({
                                tags: (on
                                    ? [...chosen, id].slice(-SHOWCASE_TAGS)
                                    : chosen.filter((other) => other !== id)
                                ).join(" "),
                            })
                        }
                    />
                )}
            </Split>
            <div className="actions">
                <button type="submit" disabled={disabled || missesTag || linkLines(links).length > 3}>
                    {submitLabel}
                </button>
                {onCancel && (
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            if (!disabled) draft.clear()
                            onCancel()
                        }}
                    >
                        {disabled ? "Close editor" : "Cancel"}
                    </button>
                )}
            </div>
        </form>
    )
}

// The member view. The bot reads the member, checks the server's rules and posts, edits or deletes its message, so each request shows as pending first
type ShowcaseProps = {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}

export function ShowcaseMember(props: ShowcaseProps) {
    return <ShowcasePage key={JSON.stringify([sessionIdentity(props.sessionToken), props.serverId])} {...props} />
}
function ShowcasePage({ client, sessionToken, serverId, connected }: ShowcaseProps) {
    const [cursors, setCursors] = useState<string[]>([])
    const cursor = cursors.at(-1) ?? null,
        texts = useTextScope()
    const view = useLiveQuery(client, dashboardApi.showcaseMember, { sessionToken, serverId, cursor })
    const [editing, setEditing] = useState<number>(),
        // Editors closed on this visit, which no draft or request opens again
        [left, setLeft] = useState<readonly number[]>([]),
        [writing, setWriting] = useState<boolean>()
    const remote = view.data?.serverId === serverId ? view.data : undefined
    // The bot looks at the channel for its tags. Without an answer the page works as it does in a channel without tags
    const asks = connected && remote !== undefined
    useEffect(() => {
        if (asks)
            void client
                .mutation(dashboardApi.showcaseLook, { sessionToken, serverId, requestId: crypto.randomUUID() })
                .catch(() => {})
    }, [client, sessionToken, serverId, asks])
    const { open, send, close } = useRequests<ShowcaseChange>({
        rows: remote?.requests,
        kind,
        ask: (operation, requestId) =>
            client.mutation(dashboardApi.showcaseRequest, { sessionToken, serverId, requestId, operation }),
        applied: (operation) => {
            if (operation.type === "create") setWriting(undefined)
            else setEditing((current) => (current === operation.showcaseNo ? undefined : current))
        },
    })
    /** The last request about a showcase or a new one, while it waits or did not work */
    const latest = (no?: number) => open.get(no === undefined ? "new" : String(no)),
        pending = (no?: number) => waits(latest(no))
    // Recent requests already belong to this session's member and server. Recover a submitted draft on returning.
    const creation = latest()?.operation,
        recoverCreate = creation?.type === "create" ? creation : undefined,
        createPending = pending()
    const editor =
        editing ??
        remote?.showcases.find(
            ({ showcaseNo, status }) =>
                status !== "failed" &&
                !left.includes(showcaseNo) &&
                (hasDraft(texts, draftOf(showcaseNo)) || latest(showcaseNo)?.operation.type === "edit"),
        )?.showcaseNo
    const result = (no?: number) => {
        const job = latest(no)
        // The button of a showcase that is being deleted says so itself
        return job?.state === "queued" ? (
            job.operation.type !== "delete" && <p role="status">Waiting for the bot to confirm this request</p>
        ) : (
            <Refused request={job} close={close} />
        )
    }
    const problem = view.error && (
        <LoadProblem>
            Showcases are not available in this server right now. They may have been turned off, or your sign-in needs a
            refresh
        </LoadProblem>
    )
    if (!remote) return problem || <SectionSkeleton label="Loading your showcases…" />
    const { settings, channel } = remote,
        tagNames = (row: Showcase) =>
            channel?.tags.filter((tag) => row.tagIds?.includes(tag.id)).map((tag) => tag.name) ?? [],
        next = view.current ? remote.nextCursor : null
    const titled = (showcaseNo: number) =>
        remote.showcases.find((row) => row.showcaseNo === showcaseNo)?.title ?? `showcase ${showcaseNo}`
    const label = (operation: ShowcaseChange) =>
        operation.type === "create"
            ? `Post ${operation.title}`
            : operation.type === "edit"
              ? `Edit ${operation.title}`
              : `Delete ${titled(operation.showcaseNo)}`
    const editContent = (row: Showcase) => {
        const operation = latest(row.showcaseNo)?.operation
        return operation?.type === "edit" ? { ...row, ...operation } : row
    }
    // The limits show once they are reached. The newest ones are on the first page
    const kept = remote.showcases.filter((row) => row.status !== "failed"),
        nextAt =
            settings.intervalMinutes === null || cursor || !kept.length
                ? 0
                : Math.max(...kept.map((row) => row.createdAt)) + settings.intervalMinutes * 60000
    const reached =
        settings.maxPerMember !== null && !cursor && kept.length >= settings.maxPerMember
            ? `Only ${plural(settings.maxPerMember, "showcase")} at once. Delete one to post another`
            : nextAt > Date.now()
              ? `The next one can go out ${shortTime(nextAt)}`
              : ""
    // Open while there is nothing yet, and when an attempt needs another look
    const unfolded =
        writing ??
        (createPending || Boolean(recoverCreate) || hasDraft(texts, draftOf()) || (!cursor && !remote.showcases.length))
    // What has no place on this page stands below it, such as a showcase further back
    const elsewhere = [...open].flatMap(([about, row]) =>
        (about === "new" ? unfolded : remote.showcases.some(({ showcaseNo }) => String(showcaseNo) === about))
            ? []
            : [row],
    )
    return (
        <>
            {problem}
            <h2 className="visually-hidden">Your showcases</h2>
            <section className="items" aria-label="Your showcases">
                {cursor && !remote.showcases.length && <p className="play-aside">No older showcases</p>}
                {remote.showcases.map((row) => (
                    <article className="panel play-showcase-row" key={row.showcaseNo}>
                        <header>
                            <h3>{row.title}</h3>
                            {statusMarks[row.status]}
                        </header>
                        <div className="phase-stage" key={editor === row.showcaseNo ? "edit" : "view"}>
                            {editor === row.showcaseNo ? (
                                <>
                                    <ShowcaseForm
                                        initial={editContent(row)}
                                        channel={row.tagIds ? channel : undefined}
                                        showcaseNo={row.showcaseNo}
                                        submitLabel="Save changes"
                                        disabled={
                                            !connected ||
                                            !view.fresh ||
                                            pending(row.showcaseNo) ||
                                            row.status !== "posted"
                                        }
                                        onCancel={() => {
                                            const job = latest(row.showcaseNo)
                                            if (job && !waits(job)) close(job.id)
                                            setLeft((current) => [...current, row.showcaseNo])
                                            setEditing(undefined)
                                        }}
                                        onSubmit={(content) =>
                                            send({ type: "edit", showcaseNo: row.showcaseNo, ...content })
                                        }
                                    />
                                    {result(row.showcaseNo)}
                                </>
                            ) : (
                                <>
                                    <p className="play-showcase-text">{row.text}</p>
                                    {tagNames(row).length > 0 && <p className="muted">{tagNames(row).join(", ")}</p>}
                                    {row.links.length > 0 && (
                                        <ul className="play-showcase-links">
                                            {row.links.map((link, index) => (
                                                <li key={`${index}:${link}`}>
                                                    <a href={link} target="_blank" rel="noopener noreferrer nofollow">
                                                        {link}
                                                    </a>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    <div className="actions">
                                        <button
                                            type="button"
                                            className="secondary"
                                            disabled={
                                                !connected ||
                                                !view.fresh ||
                                                editor !== undefined ||
                                                pending(row.showcaseNo) ||
                                                row.status !== "posted"
                                            }
                                            onClick={() => setEditing(row.showcaseNo)}
                                        >
                                            Edit
                                        </button>
                                        <AskFirst
                                            className="danger-secondary"
                                            disabled={!connected || !view.fresh || pending(row.showcaseNo)}
                                            label={`Delete ${row.title}`}
                                            question={`${row.title} and its post in the server go away for good`}
                                            confirm="Delete both"
                                            onConfirm={() => void send({ type: "delete", showcaseNo: row.showcaseNo })}
                                        >
                                            {pending(row.showcaseNo) &&
                                            latest(row.showcaseNo)?.operation.type === "delete"
                                                ? "Deleting…"
                                                : "Delete"}
                                        </AskFirst>
                                        <span className="muted">Changed {localTime(row.updatedAt)}</span>
                                    </div>
                                    {result(row.showcaseNo)}
                                </>
                            )}
                        </div>
                    </article>
                ))}
                {(cursors.length > 0 || remote.nextCursor) && (
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={!cursors.length || !view.current || editing !== undefined}
                            onClick={() => setCursors((current) => current.slice(0, -1))}
                        >
                            Newer
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={!next || editing !== undefined}
                            onClick={() => {
                                if (next) setCursors((current) => [...current, next])
                            }}
                        >
                            Older
                        </button>
                    </div>
                )}
            </section>
            <details
                className="new-item"
                open={unfolded}
                onToggle={(event) => {
                    if (event.currentTarget.open !== unfolded) setWriting(event.currentTarget.open)
                }}
            >
                <summary>New showcase</summary>
                <section aria-label="Post a showcase">
                    {!settings.channelId && <p className="notice">Staff have not chosen a channel yet</p>}
                    {reached && <p className="notice">{reached}</p>}
                    <ShowcaseForm
                        key={recoverCreate ? JSON.stringify(recoverCreate) : "new"}
                        initial={recoverCreate ?? { title: "", text: "", links: [] }}
                        channel={channel}
                        submitLabel="Post showcase"
                        disabled={!connected || !view.fresh || createPending || !settings.channelId}
                        onSubmit={(content) => send({ type: "create", ...content })}
                    />
                    {result()}
                </section>
            </details>
            <MemberRequests requests={elsewhere} label={label} close={close} />
        </>
    )
}
