import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { RolePickerMemberOperation, RolePickerRoleDisplay } from "@neonflux/contracts/role-picker"
import { colors } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { MemberRequests } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"

const REQUEST_SAFETY_MS = 10_000

// The member view. The bot reads the member's roles in a lookup, and claims and drops wait for the bot like other dashboard requests
export function RolePickerMember({
    client,
    sessionToken,
    serverId,
    connected,
    title = "Role picker",
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    /** The region and heading, which differ from the settings form's when a manager opens this page beside it */
    title?: string
}) {
    const { data: remote, error } = useLiveQuery(client, dashboardApi.rolePickerMember, { sessionToken, serverId })
    const [sending, setSending] = useState(false),
        [lookupPending, setLookupPending] = useState<{
            jobId?: string | undefined
            priorSettled: ReadonlySet<string>
            priorObservedAt: number | undefined
        } | null>(null),
        [notice, setNotice] = useState("")
    const looked = useRef(false)
    const sendingRef = useRef(false)
    const pendingLookup =
        remote?.requests.some((row) => row.state === "queued" && row.operation.type === "lookup") ?? false
    const lookupFinished = Boolean(
        lookupPending &&
        remote?.requests.some(
            (row) =>
                row.operation.type === "lookup" &&
                row.state !== "queued" &&
                (row.id === lookupPending.jobId || !lookupPending.priorSettled.has(row.id)),
        ),
    )
    const snapshotUpdated = Boolean(
        lookupPending && remote?.snapshot && remote.snapshot.observedAt !== lookupPending.priorObservedAt,
    )
    const lookupRequested = lookupPending !== null && !lookupFinished && !snapshotUpdated
    async function send(operation: RolePickerMemberOperation) {
        if (!connected || sendingRef.current) return
        if (operation.type === "lookup" && (pendingLookup || lookupRequested)) return
        sendingRef.current = true
        setSending(true)
        setNotice("")
        if (operation.type === "lookup") {
            const priorSettled = new Set(
                (remote?.requests ?? [])
                    .filter((row) => row.operation.type === "lookup" && row.state !== "queued")
                    .map((row) => row.id),
            )
            setLookupPending({ priorSettled, priorObservedAt: remote?.snapshot?.observedAt })
        }
        try {
            const result = await client.mutation(dashboardApi.rolePickerRequest, {
                sessionToken,
                serverId,
                requestId: crypto.randomUUID(),
                operation,
            })
            if (operation.type === "lookup") {
                setLookupPending((current) => (current ? { ...current, jobId: result?.jobId } : null))
            }
        } catch (cause) {
            if (operation.type === "lookup") setLookupPending(null)
            setNotice(requestError(cause))
        } finally {
            sendingRef.current = false
            setSending(false)
        }
    }
    // One lookup when the view opens without fresh roles, so the menus can show what you hold
    useEffect(() => {
        if (!remote || looked.current || !connected) return
        looked.current = true
        if (!remote.snapshot && !pendingLookup) void send({ type: "lookup" })
    }, [remote, connected])
    useEffect(() => {
        if (!lookupPending) return
        if (snapshotUpdated || pendingLookup || lookupFinished) {
            setLookupPending(null)
        }
    }, [lookupPending, snapshotUpdated, pendingLookup, lookupFinished])
    useEffect(() => {
        if (!lookupPending) return
        const timer = setTimeout(() => setLookupPending(null), REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [lookupPending])
    // Role names and colors come from the bot: The last lookup's read first, then the names stored with the menus at their last save
    const roles = new Map<string, RolePickerRoleDisplay>(
        [...(remote?.menus.flatMap((menu) => menu.display ?? []) ?? []), ...(remote?.snapshot?.roles ?? [])].map(
            (role) => [role.roleId, role],
        ),
    )
    const name = (roleId: string) => roles.get(roleId)?.name ?? "Unnamed role"
    const swatch = (roleId: string) => {
        const color = roles.get(roleId)?.color ?? 0
        return color ? (
            <span
                aria-hidden="true"
                style={{
                    display: "inline-block",
                    width: "0.75em",
                    height: "0.75em",
                    borderRadius: "50%",
                    marginRight: "0.4em",
                    background: colors.toHex(color),
                }}
            />
        ) : null
    }
    const label = (operation: RolePickerMemberOperation) =>
        operation.type === "lookup"
            ? "Check my roles"
            : `${operation.type === "claim" ? "Claim" : "Drop"} ${name(operation.roleId)}`
    if (error)
        return (
            <section className="panel">
                <p role="alert" className="notice error">
                    The role picker is not available in this server right now. It may have been turned off, or your
                    sign-in needs a refresh
                </p>
            </section>
        )
    if (!remote) return <SectionSkeleton variant="cards" label="Loading the role picker…" />
    const snapshot = remote.snapshot,
        refreshingRoles = pendingLookup || lookupRequested,
        checkingRoles = refreshingRoles || (connected && !snapshot && !notice && !looked.current),
        usable = connected && !sending && Boolean(snapshot?.allowed)
    return (
        <>
            <section className="panel" aria-label={title}>
                <h2>{title}</h2>
                <p className="muted">Choose or remove your roles below</p>
                {!snapshot && (
                    <p role="status" className="notice">
                        {checkingRoles ? "Checking your current roles…" : "Your current roles are not loaded yet"}
                    </p>
                )}
                {snapshot && !snapshot.allowed && (
                    <p role="alert" className="notice error">
                        You cannot use the role picker in this server
                    </p>
                )}
                {!remote.menus.length && <p className="muted">No menus are set up yet</p>}
                {remote.menus.map((menu) => (
                    <fieldset className="mapping-row" key={menu.name}>
                        <legend>{menu.name}</legend>
                        {menu.description && <p>{menu.description}</p>}
                        <p className="field-help">
                            {menu.mode === "single"
                                ? "Choose one. Claiming a role drops the other role of this menu"
                                : "Choose any number"}
                        </p>
                        <ul className="request-list">
                            {menu.roleIds.map((roleId) => {
                                const held = snapshot?.roleIds.includes(roleId) ?? false
                                const pending = remote.requests.some(
                                    (row) =>
                                        row.state === "queued" &&
                                        row.operation.type !== "lookup" &&
                                        row.operation.roleId === roleId,
                                )
                                return (
                                    <li key={roleId}>
                                        {swatch(roleId)}
                                        {name(roleId)}
                                        {held && <span className="muted"> · You have this role</span>}{" "}
                                        <button
                                            type="button"
                                            className={held ? "secondary" : undefined}
                                            disabled={!usable || pending}
                                            aria-label={`${held ? "Drop" : "Claim"} ${name(roleId)}`}
                                            onClick={() =>
                                                void send({ type: held ? "drop" : "claim", menu: menu.name, roleId })
                                            }
                                        >
                                            {pending ? "Pending…" : held ? "Drop" : "Claim"}
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                    </fieldset>
                ))}
                <div className="actions">
                    <button
                        type="button"
                        className="secondary"
                        data-refreshing={refreshingRoles ? "true" : undefined}
                        disabled={!connected || sending || refreshingRoles}
                        onClick={() => void send({ type: "lookup" })}
                    >
                        <svg
                            className="inline-refresh-icon"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            aria-hidden="true"
                        >
                            <path
                                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                                stroke="currentColor"
                                strokeWidth="1.7"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                        <span>{refreshingRoles ? "Checking…" : "Refresh my roles"}</span>
                    </button>
                    {snapshot && (
                        <span className="muted">
                            Roles checked {localTime(snapshot.observedAt)}. This check expires after ten minutes
                        </span>
                    )}
                </div>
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
