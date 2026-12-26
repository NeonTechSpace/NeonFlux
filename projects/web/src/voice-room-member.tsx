import type { ConvexReactClient } from "convex/react"
import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { isVoiceChannelName, isVoiceRegion, type VoiceMemberOperation, type VoiceRoom } from "@neonflux/contracts/voice"
import { format, snowflakes } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { MemberRequests } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { AskFirst, Fold } from "./form-parts"
import { MemberField, MemberHelp, RegionField } from "./configuration-fields"

/** A room's state is read again when the page opens after this long */
const STALE_MS = 600000
const REQUEST_SAFETY_MS = 10_000
function memberId(value: string): string {
    const trimmed = value.trim()
    const parsed = format.tryParseMention(trimmed)
    return parsed.ok && parsed.value.kind === "user" ? parsed.value.id : trimmed
}
const validMember = (value: string) => {
    const id = memberId(value)
    return id !== "0" && snowflakes.isValid(id)
}

/** What happened to the room, once the bot did it */
const done = (operation: VoiceMemberOperation, person: string) => {
    switch (operation.type) {
        case "allow":
            return `${person} can join and see the room`
        case "block":
            return `${person} is blocked from the room`
        case "transfer":
            return `The room belongs to ${person} now`
        case "rename":
            return `The room is called ${operation.name}`
        case "limit":
            return operation.limit ? `${operation.limit} people fit in the room` : "Everyone fits in the room"
        case "region":
            return "The voice region is set"
        case "lock":
            return "The room is locked"
        case "unlock":
            return "The room is open"
        case "hide":
            return "The room is hidden"
        case "show":
            return "Everyone can see the room"
        case "lookup":
            return ""
    }
}
const label = (operation: VoiceMemberOperation) => {
    switch (operation.type) {
        case "lookup":
            return "Check my room"
        case "rename":
            return `Rename to ${operation.name}`
        case "limit":
            return operation.limit ? `Limit to ${operation.limit} members` : "Remove the member limit"
        case "region":
            return operation.region ? `Use region ${operation.region}` : "Use the automatic region"
        case "lock":
            return "Lock"
        case "unlock":
            return "Unlock"
        case "hide":
            return "Hide"
        case "show":
            return "Show"
        case "allow":
            return `Allow member ${operation.userId}`
        case "block":
            return `Block member ${operation.userId}`
        case "transfer":
            return `Give to member ${operation.userId}`
    }
}

function RoomControls({
    room,
    disabled,
    send,
}: {
    room: VoiceRoom
    disabled: boolean
    /** Resolves to whether the bot has the request */
    send: (operation: VoiceMemberOperation) => Promise<boolean>
}) {
    const helpId = useId(),
        view = room.view,
        roomId = room.channelId
    const remoteName = view?.name ?? "",
        remoteLimit = String(view?.userLimit ?? 0),
        remoteRegion = view?.region ?? ""
    const [name, setName] = useState(remoteName),
        [limit, setLimit] = useState(remoteLimit),
        [region, setRegion] = useState(remoteRegion),
        [member, setMember] = useState("")
    const syncedRef = useRef({ name: remoteName, limit: remoteLimit, region: remoteRegion })
    useEffect(() => {
        const previous = syncedRef.current
        if (remoteName !== previous.name) {
            setName((current) => (current === previous.name ? remoteName : current))
        }
        if (remoteLimit !== previous.limit) {
            setLimit((current) => (current === previous.limit ? remoteLimit : current))
        }
        if (remoteRegion !== previous.region) {
            setRegion((current) => (current === previous.region ? remoteRegion : current))
        }
        syncedRef.current = { name: remoteName, limit: remoteLimit, region: remoteRegion }
    }, [remoteName, remoteLimit, remoteRegion])
    const limitNumber = Number(limit),
        nameValid = isVoiceChannelName(name),
        limitValid = /^\d{1,2}$/.test(limit.trim()),
        regionValid = !region.trim() || isVoiceRegion(region.trim()),
        memberValid = validMember(member)
    const about = (type: "allow" | "block" | "transfer") =>
        void send({ type, roomId, userId: memberId(member) }).then((sent) => {
            if (sent) setMember("")
        })
    /** One field with its button, which Enter presses too */
    const submit = (ready: boolean, operation: () => void) => (event: FormEvent) => {
        event.preventDefault()
        if (ready && !disabled) operation()
    }
    const canRename = nameValid && name.trim() !== remoteName,
        canLimit = limitValid && limit.trim() !== remoteLimit,
        canMove = regionValid && region.trim() !== remoteRegion
    return (
        <div className="play-room" role="group" aria-label={view?.name ?? `Room ${roomId}`}>
            <h3>{view?.name ?? `Room ${roomId}`}</h3>
            {!view && (
                <p role="status" className="notice">
                    The bot has not read this room yet
                </p>
            )}
            <div className="play-room-switches">
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(view?.locked)}
                        disabled={disabled || !view}
                        onChange={() => void send({ type: view?.locked ? "unlock" : "lock", roomId })}
                    />
                    Locked: Only people you allow can join
                </label>
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(view?.hidden)}
                        disabled={disabled || !view}
                        onChange={() => void send({ type: view?.hidden ? "show" : "hide", roomId })}
                    />
                    Hidden: Only people you allow can see it
                </label>
            </div>
            <form
                className="play-inline-fields"
                onSubmit={submit(canRename, () => void send({ type: "rename", roomId, name: name.trim() }))}
            >
                <label>
                    Room name
                    <input
                        maxLength={100}
                        value={name}
                        disabled={disabled}
                        onChange={(event) => setName(event.target.value)}
                    />
                </label>
                <button type="submit" className="secondary" disabled={disabled || !canRename}>
                    Rename
                </button>
            </form>
            <form
                className="play-inline-fields"
                onSubmit={submit(canLimit, () => void send({ type: "limit", roomId, limit: limitNumber }))}
            >
                <label>
                    How many people fit, 0 for no limit
                    <input
                        inputMode="numeric"
                        maxLength={2}
                        value={limit}
                        disabled={disabled}
                        onChange={(event) => setLimit(event.target.value)}
                    />
                </label>
                <button type="submit" className="secondary" disabled={disabled || !canLimit}>
                    Set limit
                </button>
            </form>
            <form className="play-inline-fields" onSubmit={submit(memberValid, () => about("allow"))}>
                <MemberField
                    label="Member ID or mention"
                    helpId={helpId}
                    value={member}
                    disabled={disabled}
                    onChange={setMember}
                />
                <button type="submit" className="secondary" disabled={disabled || !memberValid}>
                    Allow
                </button>
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || !memberValid}
                    onClick={() => about("block")}
                >
                    Block
                </button>
                <AskFirst
                    disabled={disabled || !memberValid}
                    question="The room belongs to that member then, and only they or staff can give it back"
                    confirm="Give it away"
                    onConfirm={() => about("transfer")}
                >
                    Give room
                </AskFirst>
                <MemberHelp id={helpId} />
            </form>
            <Fold summary="Voice region">
                <form
                    className="play-inline-fields"
                    onSubmit={submit(
                        canMove,
                        () => void send({ type: "region", roomId, region: region.trim() || null }),
                    )}
                >
                    <RegionField value={region} disabled={disabled} regions={view?.regions} onChange={setRegion} />
                    <button type="submit" className="secondary" disabled={disabled || !canMove}>
                        Set region
                    </button>
                </form>
            </Fold>
        </div>
    )
}

// The member view. The bot reads the member and the room fresh and applies the chat commands' rule to each request, so the website decides nothing
export function VoiceRoomMember({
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
    const { data: remote, error } = useLiveQuery(client, dashboardApi.voiceMember, { sessionToken, serverId })
    const [sending, setSending] = useState(false),
        [notice, setNotice] = useState(""),
        [pendingJobId, setPendingJobId] = useState<string | null>(null),
        [sent, setSent] = useState<{ jobId: string; operation: VoiceMemberOperation }>()
    const looked = useRef<string | undefined>(undefined)
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const room = remote?.rooms[0],
        remotePending = remote?.requests.some((row) => row.state === "queued") ?? false,
        pendingObserved = Boolean(pendingJobId && remote?.requests.some((row) => row.id === pendingJobId)),
        pendingLatch = Boolean(pendingJobId && !pendingObserved),
        pending = remotePending || pendingLatch
    useEffect(() => {
        if (pendingObserved) setPendingJobId(null)
    }, [pendingObserved])
    useEffect(() => {
        if (!pendingJobId) return
        const timer = setTimeout(() => {
            if (mountedRef.current) setPendingJobId(null)
        }, REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [pendingJobId])
    async function send(operation: VoiceMemberOperation) {
        if (!connected || sendingRef.current || pending) return false
        sendingRef.current = true
        setSending(true)
        setNotice("")
        setSent(undefined)
        try {
            const result = await client.mutation(dashboardApi.voiceRequest, {
                sessionToken,
                serverId,
                requestId: crypto.randomUUID(),
                operation,
            })
            const jobId =
                result && typeof result === "object" && "jobId" in result
                    ? (result as { jobId?: unknown }).jobId
                    : undefined
            if (mountedRef.current && typeof jobId === "string" && jobId) {
                setPendingJobId(jobId)
                setSent({ jobId, operation })
            }
            return true
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
            return false
        } finally {
            sendingRef.current = false
            if (mountedRef.current) setSending(false)
        }
    }
    // One read of the room when the page opens without a recent one
    useEffect(() => {
        if (!room || !connected || looked.current === room.channelId || pending || sendingRef.current) return
        looked.current = room.channelId
        if (!room.view || Date.now() - room.view.observedAt > STALE_MS) void send({ type: "lookup" })
    }, [room, connected, pending])
    if (error)
        return (
            <section className="panel">
                <p role="alert" className="notice error">
                    Temporary voice rooms are not available in this server right now, or your sign-in needs a refresh
                </p>
            </section>
        )
    if (!remote) return <SectionSkeleton label="Loading your voice room…" />
    const disabled = !connected || sending || pending
    const worked =
        sent && remote.requests.some((row) => row.id === sent.jobId && row.state === "applied")
            ? done(sent.operation, "userId" in sent.operation ? `Member ${sent.operation.userId}` : "")
            : ""
    return (
        <>
            <section className="panel" aria-label="Your voice room">
                {!remote.rooms.length && (
                    <p className="muted">
                        You have no room right now. Join a voice channel that opens rooms to get one
                    </p>
                )}
                {remote.rooms.map((row) => (
                    <RoomControls key={row.channelId} room={row} disabled={disabled} send={send} />
                ))}
                {/* A room that was given away is gone from this page */}
                {!room && worked && (
                    <p className="success" role="status">
                        {worked}
                    </p>
                )}
                {room && (
                    <div className="actions">
                        <button
                            type="button"
                            className="quiet"
                            disabled={disabled}
                            onClick={() => void send({ type: "lookup" })}
                        >
                            Check my room again
                        </button>
                        <span className="muted" role="status">
                            {sending || pending
                                ? "Working on it…"
                                : worked
                                  ? worked
                                  : room.view
                                    ? `Checked ${localTime(room.view.observedAt)}`
                                    : ""}
                        </span>
                    </div>
                )}
                {notice && (
                    <p role="alert" className="notice error">
                        {notice}
                    </p>
                )}
            </section>
            <MemberRequests requests={remote.requests} label={label} />
        </>
    )
}
