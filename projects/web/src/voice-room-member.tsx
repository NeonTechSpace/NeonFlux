import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import { isVoiceChannelName, isVoiceRegion, type VoiceMemberOperation, type VoiceRoom } from "@neonflux/contracts/voice"
import { format, snowflakes } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { MemberRequests } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { Fold } from "./form-parts"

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
    send: (operation: VoiceMemberOperation) => void
}) {
    const view = room.view,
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
                        onChange={() => send({ type: view?.locked ? "unlock" : "lock", roomId })}
                    />
                    Locked: Only people you allow can join
                </label>
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(view?.hidden)}
                        disabled={disabled || !view}
                        onChange={() => send({ type: view?.hidden ? "show" : "hide", roomId })}
                    />
                    Hidden: Only people you allow can see it
                </label>
            </div>
            <div className="play-inline-fields">
                <label>
                    Room name
                    <input
                        maxLength={100}
                        value={name}
                        disabled={disabled}
                        onChange={(event) => setName(event.target.value)}
                    />
                </label>
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || !nameValid || name.trim() === remoteName}
                    onClick={() => send({ type: "rename", roomId, name: name.trim() })}
                >
                    Rename
                </button>
            </div>
            <div className="play-inline-fields">
                <label>
                    Room for, 0 for everyone
                    <input
                        inputMode="numeric"
                        maxLength={2}
                        value={limit}
                        disabled={disabled}
                        onChange={(event) => setLimit(event.target.value)}
                    />
                </label>
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || !limitValid || limit.trim() === remoteLimit}
                    onClick={() => send({ type: "limit", roomId, limit: limitNumber })}
                >
                    Set limit
                </button>
            </div>
            <div className="play-inline-fields">
                <label>
                    Member ID or mention
                    <input value={member} disabled={disabled} onChange={(event) => setMember(event.target.value)} />
                </label>
                {(["allow", "block", "transfer"] as const).map((type) => (
                    <button
                        key={type}
                        type="button"
                        className="secondary"
                        disabled={disabled || !memberValid}
                        onClick={() => send({ type, roomId, userId: memberId(member) })}
                    >
                        {type === "allow" ? "Allow" : type === "block" ? "Block" : "Give room"}
                    </button>
                ))}
            </div>
            <Fold summary="Voice region">
                <div className="play-inline-fields">
                    <label>
                        Region, empty for automatic
                        <input
                            maxLength={64}
                            value={region}
                            disabled={disabled}
                            onChange={(event) => setRegion(event.target.value)}
                        />
                    </label>
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled || !regionValid || region.trim() === remoteRegion}
                        onClick={() => send({ type: "region", roomId, region: region.trim() || null })}
                    >
                        Set region
                    </button>
                </div>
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
        [pendingJobId, setPendingJobId] = useState<string | null>(null)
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
        if (!connected || sendingRef.current || pending) return
        sendingRef.current = true
        setSending(true)
        setNotice("")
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
            if (mountedRef.current && typeof jobId === "string" && jobId) setPendingJobId(jobId)
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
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
    return (
        <>
            <section className="panel" aria-label="Your voice room">
                {!remote.rooms.length && (
                    <p className="muted">
                        You have no room right now. Join a voice channel that opens rooms to get one
                    </p>
                )}
                {remote.rooms.map((row) => (
                    <RoomControls
                        key={row.channelId}
                        room={row}
                        disabled={disabled}
                        send={(operation) => void send(operation)}
                    />
                ))}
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
