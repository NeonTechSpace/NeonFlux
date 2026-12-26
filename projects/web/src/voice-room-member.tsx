import type { ConvexReactClient } from "convex/react"
import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { isVoiceChannelName, isVoiceRegion, type VoiceMemberOperation, type VoiceRoom } from "@neonflux/contracts/voice"
import { format, snowflakes } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { MemberRequests, Refused, useRequests, waits } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { AskFirst, Fold } from "./form-parts"
import { MemberField, MemberHelp, RegionField } from "./configuration-fields"

/** A room's state is read again when the page opens after this long */
const STALE_MS = 600000
function memberId(value: string): string {
    const trimmed = value.trim()
    const parsed = format.tryParseMention(trimmed)
    return parsed.ok && parsed.value.kind === "user" ? parsed.value.id : trimmed
}
const validMember = (value: string) => {
    const id = memberId(value)
    return id !== "0" && snowflakes.isValid(id)
}
/** What a request changes in which room, so a later one about the same speaks for it, and one about an earlier room stays there */
function kind(operation: VoiceMemberOperation) {
    if (operation.type === "lookup") return "lookup"
    const about = (what: string) => `${operation.roomId} ${what}`
    switch (operation.type) {
        case "lock":
        case "unlock":
            return about("lock")
        case "hide":
        case "show":
            return about("hide")
        case "allow":
        case "block":
            return about(`member ${operation.userId}`)
        default:
            return about(operation.type)
    }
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
    requests: { open, send, close },
}: {
    room: VoiceRoom
    disabled: boolean
    requests: ReturnType<typeof useRequests<VoiceMemberOperation>>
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
    const request = (what: string) => open.get(`${roomId} ${what}`),
        /** The change that is on its way. The page shows the room as if it was done */
        coming = (what: string) => (waits(request(what)) ? request(what)!.operation : undefined)
    const locking = coming("lock"),
        hiding = coming("hide"),
        renaming = coming("rename"),
        limiting = coming("limit"),
        moving = coming("region")
    const locked = locking ? locking.type === "lock" : Boolean(view?.locked),
        hidden = hiding ? hiding.type === "hide" : Boolean(view?.hidden),
        shownName = renaming?.type === "rename" ? renaming.name : remoteName,
        shownLimit = limiting?.type === "limit" ? String(limiting.limit) : remoteLimit,
        shownRegion = moving?.type === "region" ? (moving.region ?? "") : remoteRegion
    const limitNumber = Number(limit),
        nameValid = isVoiceChannelName(name),
        limitValid = /^\d{1,2}$/.test(limit.trim()),
        regionValid = !region.trim() || isVoiceRegion(region.trim()),
        memberValid = validMember(member)
    // The request stands below the field with its member, so the field is free for the next one
    const about = (type: "allow" | "block" | "transfer") => {
        void send({ type, roomId, userId: memberId(member) })
        setMember("")
    }
    /** One field with its button, which Enter presses too */
    const submit = (ready: boolean, operation: () => void) => (event: FormEvent) => {
        event.preventDefault()
        if (ready && !disabled) operation()
    }
    const canRename = nameValid && name.trim() !== shownName,
        canLimit = limitValid && limit.trim() !== shownLimit,
        canMove = regionValid && region.trim() !== shownRegion
    const refused = (what: string) => <Refused request={request(what)} close={close} />,
        title = shownName || `Room ${roomId}`
    return (
        <div className="play-room" role="group" aria-label={title}>
            <h3>{title}</h3>
            {!view && (
                <p role="status" className="notice">
                    The bot has not read this room yet
                </p>
            )}
            <div className="play-room-switches">
                <label>
                    <input
                        type="checkbox"
                        checked={locked}
                        disabled={disabled || !view}
                        onChange={() => void send({ type: locked ? "unlock" : "lock", roomId })}
                    />
                    Locked: Only people you allow can join
                </label>
                <label>
                    <input
                        type="checkbox"
                        checked={hidden}
                        disabled={disabled || !view}
                        onChange={() => void send({ type: hidden ? "show" : "hide", roomId })}
                    />
                    Hidden: Only people you allow can see it
                </label>
            </div>
            {refused("lock")}
            {refused("hide")}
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
            {refused("rename")}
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
            {refused("limit")}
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
            <MemberRequests
                className="request-list"
                requests={[...open.values()].filter(
                    ({ operation }) => "userId" in operation && operation.roomId === roomId,
                )}
                label={label}
                close={close}
            />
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
            {refused("region")}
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
    const [worked, setWorked] = useState("")
    const requests = useRequests<VoiceMemberOperation>({
        rows: remote?.requests,
        kind,
        ask: (operation, requestId) => {
            setWorked("")
            return client.mutation(dashboardApi.voiceRequest, { sessionToken, serverId, requestId, operation })
        },
        applied: (operation) => setWorked(done(operation, "userId" in operation ? `Member ${operation.userId}` : "")),
    })
    const { open, send, close } = requests,
        looked = useRef<string | undefined>(undefined),
        room = remote?.rooms[0],
        looking = waits(open.get("lookup")),
        disabled = !connected || error
    // One read of the room when the page opens without a recent one
    useEffect(() => {
        if (!room || disabled || looking || looked.current === room.channelId) return
        looked.current = room.channelId
        if (!room.view || Date.now() - room.view.observedAt > STALE_MS) void send({ type: "lookup" })
    }, [room, disabled, looking])
    const problem = error && (
        <LoadProblem>
            Temporary voice rooms are not available in this server right now, or your sign-in needs a refresh
        </LoadProblem>
    )
    if (!remote) return problem || <SectionSkeleton label="Loading your voice room…" />
    return (
        <>
            {/* What was typed stays while a sign-in that ran out is renewed */}
            {problem}
            <section className="panel" aria-label="Your voice room">
                {!remote.rooms.length && (
                    <p className="muted">
                        You have no room right now. Join a voice channel that opens rooms to get one
                    </p>
                )}
                {remote.rooms.map((row) => (
                    <RoomControls key={row.channelId} room={row} disabled={disabled} requests={requests} />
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
                            disabled={disabled || looking}
                            onClick={() => void send({ type: "lookup" })}
                        >
                            Check my room again
                        </button>
                        <span className="muted" role="status">
                            {[...open.values()].some(waits)
                                ? "Working on it…"
                                : worked || (room.view ? `Checked ${localTime(room.view.observedAt)}` : "")}
                        </span>
                    </div>
                )}
                <Refused request={open.get("lookup")} close={close} />
            </section>
        </>
    )
}
