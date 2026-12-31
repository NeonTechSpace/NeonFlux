import type { DashboardVerificationDesk } from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import { dashboardApi } from "./dashboard-api"
import { AskFirst } from "./form-parts"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"

type List = NonNullable<DashboardVerificationDesk["list"]>
type Member = List["members"][number]
/** What the page asks the bot for. from holds where the pages before this one started */
interface Wanted {
    filter: "waiting" | "verified"
    text: string
    offset: number
    from: readonly number[]
}
/** The pause after the last key before Fluxer is asked */
const TYPING_MS = 350
/** How long an answer may take before the page says that none came */
const ANSWER_MS = 20000
/** Fluxer puts its member list together when it is first asked, which takes a moment */
const INDEXING_MS = 4000
const failures: Record<NonNullable<List["failure"]>, string> = {
    access: "NeonFlux could not confirm that you manage this server",
    indexing: "Fluxer is putting its member list together. This takes a moment",
    error: "Fluxer could not list the members right now",
}
const notes: Partial<Record<Member["standing"], string>> = {
    staff: "Never has to verify",
    earlier: "Accepted earlier rules",
}

/** Everyone in the server by whether they are verified. Whoever manages it can mark someone as verified or take that back */
export function VerificationMembers({
    client,
    sessionToken,
    serverId,
    connected,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}) {
    const [wanted, setWanted] = useState<Wanted>({ filter: "waiting", text: "", offset: 0, from: [] }),
        [typed, setTyped] = useState(""),
        [asked, setAsked] = useState<number>(),
        [notice, setNotice] = useState(""),
        [late, setLate] = useState(false),
        [again, setAgain] = useState(0)
    const { data, error } = useLiveQuery(client, dashboardApi.verificationDesk, { sessionToken, serverId })
    const latest = useRef(0),
        token = useRef(sessionToken)
    token.current = sessionToken
    const { filter, text, offset } = wanted
    useEffect(() => {
        const text = typed.trim()
        if (text === wanted.text) return
        const timer = setTimeout(
            () => setWanted((current) => ({ ...current, text, offset: 0, from: [] })),
            text ? TYPING_MS : 0,
        )
        return () => clearTimeout(timer)
    }, [typed, wanted.text])
    useEffect(() => {
        if (!connected) return
        const turn = ++latest.current
        setLate(false)
        setNotice("")
        client
            .mutation(dashboardApi.listVerification, {
                sessionToken: token.current,
                serverId,
                // A name is looked for among everyone, so nobody has to guess on which side they are
                filter: text ? "all" : filter,
                text,
                offset,
            })
            .then(
                ({ requestedAt }) => turn === latest.current && setAsked(requestedAt),
                (cause) => turn === latest.current && setNotice(requestError(cause)),
            )
        const timer = setTimeout(() => turn === latest.current && setLate(true), ANSWER_MS)
        return () => clearTimeout(timer)
    }, [client, serverId, connected, filter, text, offset, again])
    const list = asked !== undefined && data?.list && data.list.requestedAt >= asked ? data.list : undefined,
        waiting = !list || list.state === "queued",
        failure = list?.state === "failed" ? (list.failure ?? "error") : undefined
    useEffect(() => {
        if (failure !== "indexing") return
        const timer = setTimeout(() => setAgain((count) => count + 1), INDEXING_MS)
        return () => clearTimeout(timer)
    }, [failure, asked])
    // The members of the last answer stay until the next one is there
    const [shown, setShown] = useState<List>()
    if (list?.state === "done" && list !== shown) setShown(list)
    const changes = new Map((data?.changes ?? []).map((change) => [change.memberId, change])),
        [sending, setSending] = useState<ReadonlySet<string>>(new Set())
    const change = async (member: Member, kind: "grant" | "revoke") => {
        setNotice("")
        setSending((current) => new Set(current).add(member.id))
        try {
            await client.mutation(dashboardApi.changeVerification, {
                sessionToken: token.current,
                serverId,
                memberId: member.id,
                kind,
            })
        } catch (cause) {
            setNotice(requestError(cause))
        }
        setSending((current) => new Set([...current].filter((id) => id !== member.id)))
    }
    const members = shown?.members ?? [],
        problem =
            notice || (failure ? failures[failure] : waiting && late ? "NeonFlux did not answer. Is it online?" : "")
    return (
        <section className="panel members" aria-label="Members">
            <h2>Members</h2>
            <div className="members-find">
                <div className="segmented-bar" role="group" aria-label="Which members">
                    {(["waiting", "verified"] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            className={!text && filter === value ? "seg-btn is-active" : "seg-btn"}
                            aria-pressed={!text && filter === value}
                            onClick={() => {
                                setTyped("")
                                setWanted({ filter: value, text: "", offset: 0, from: [] })
                            }}
                        >
                            {value === "waiting" ? "Not verified" : "Verified"}
                        </button>
                    ))}
                </div>
                <input
                    type="search"
                    aria-label="Search all members"
                    placeholder="Search all members"
                    autoComplete="off"
                    maxLength={100}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                />
            </div>
            <div className="members-results">
                {(problem || error) && (
                    <p className={failure === "indexing" ? "notice" : "notice error"} role="alert">
                        <span>{problem || "The members could not be loaded"}</span>
                        {failure !== "indexing" && (
                            <button type="button" className="secondary" onClick={() => setAgain((count) => count + 1)}>
                                Try again
                            </button>
                        )}
                    </p>
                )}
                {!shown && !problem && !error && (
                    <p className="muted" role="status">
                        Loading the members…
                    </p>
                )}
                {shown && !members.length && !waiting && (
                    <p className="muted" role="status">
                        {shown.text
                            ? "Nobody has this name"
                            : shown.filter === "waiting"
                              ? "Everyone here is verified"
                              : "Nobody is verified yet"}
                    </p>
                )}
                <ul className="member-rows" aria-busy={waiting || undefined}>
                    {members.map((member) => {
                        const last = changes.get(member.id),
                            busy = sending.has(member.id) || last?.state === "queued",
                            verified = member.standing === "verified"
                        return (
                            <li key={member.id}>
                                <span className="member-name">
                                    <strong>{member.name}</strong>
                                    {member.username !== member.name && (
                                        <span className="muted">{member.username}</span>
                                    )}
                                </span>
                                {(notes[member.standing] || (shown?.text && verified)) && (
                                    <span className="muted">{notes[member.standing] ?? "Verified"}</span>
                                )}
                                {busy ? (
                                    <span className="muted member-action" role="status">
                                        {last?.kind === "revoke" ? "Taking it back…" : "Letting them in…"}
                                    </span>
                                ) : verified ? (
                                    <AskFirst
                                        modal
                                        question={`${member.name} loses access until they verify again`}
                                        confirm="Revoke"
                                        label={`Revoke ${member.name}`}
                                        disabled={!connected}
                                        onConfirm={() => void change(member, "revoke")}
                                    >
                                        Revoke
                                    </AskFirst>
                                ) : (
                                    member.standing !== "staff" && (
                                        <button
                                            type="button"
                                            className="secondary"
                                            aria-label={`Mark ${member.name} as verified`}
                                            disabled={!connected}
                                            onClick={() => void change(member, "grant")}
                                        >
                                            Mark as verified
                                        </button>
                                    )
                                )}
                                {!busy && last?.state === "failed" && (
                                    <p className="notice error" role="alert">
                                        {last.error ?? "This did not work. Try again"}
                                    </p>
                                )}
                            </li>
                        )
                    })}
                </ul>
                {(wanted.from.length > 0 || shown?.next !== undefined) && (
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={!wanted.from.length || waiting}
                            onClick={() =>
                                setWanted((current) => ({
                                    ...current,
                                    offset: current.from.at(-1) ?? 0,
                                    from: current.from.slice(0, -1),
                                }))
                            }
                        >
                            Back
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={shown?.next === undefined || waiting}
                            onClick={() => {
                                const next = shown?.next
                                if (next === undefined) return
                                setWanted((current) => ({
                                    ...current,
                                    offset: next,
                                    from: [...current.from, current.offset],
                                }))
                            }}
                        >
                            More
                        </button>
                    </div>
                )}
            </div>
        </section>
    )
}
