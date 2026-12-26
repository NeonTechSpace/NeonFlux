import { titleOf } from "./form-parts"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { RolePickerMemberOperation, RolePickerRoleDisplay } from "@neonflux/contracts/role-picker"
import { useClosedNotices } from "./closed-notices"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { Empty } from "./page-parts"
import { SectionSkeleton } from "./section-skeleton"
import { RoleTag } from "./welcome-parts"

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
        [pendingOps, setPendingOps] = useState<
            Array<{ jobId?: string | undefined; menu: string; roleId: string; type: "claim" | "drop"; at: number }>
        >([]),
        [notice, setNotice] = useState("")
    const [closed, close] = useClosedNotices(),
        earlier = useRef<ReadonlySet<string>>(undefined)
    if (remote && !earlier.current) earlier.current = new Set(remote.requests.map((row) => row.id))
    // The server keeps the read roles for ten minutes. A page that is open longer goes on with the last ones it had, and each change
    // reads them again
    const [known, setKnown] = useState(remote?.snapshot ?? null)
    if (remote?.snapshot && remote.snapshot !== known) setKnown(remote.snapshot)
    const looked = useRef(false)
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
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
    const activePendingOps = pendingOps.filter(
        (item) => !(item.jobId && (remote?.requests.some((row) => row.id === item.jobId) ?? false)),
    )
    useEffect(() => {
        if (activePendingOps.length !== pendingOps.length) {
            setPendingOps(activePendingOps)
        }
    }, [activePendingOps.length, pendingOps.length])
    useEffect(() => {
        if (!pendingOps.length) return
        const now = Date.now()
        const earliest = Math.min(...pendingOps.map((item) => item.at + REQUEST_SAFETY_MS))
        const delay = Math.max(0, earliest - now)
        const timer = setTimeout(() => {
            if (!mountedRef.current) return
            const cutoff = Date.now() - REQUEST_SAFETY_MS
            setPendingOps((current) => current.filter((item) => item.at > cutoff))
        }, delay)
        return () => clearTimeout(timer)
    }, [pendingOps])
    const isRolePending = (roleId: string) =>
        (remote?.requests.some(
            (row) => row.state === "queued" && row.operation.type !== "lookup" && row.operation.roleId === roleId,
        ) ??
            false) ||
        activePendingOps.some((item) => item.roleId === roleId)
    const isMenuPending = (menuName: string, menuRoleIds: readonly string[]) =>
        (remote?.requests.some(
            (row) =>
                row.state === "queued" &&
                row.operation.type !== "lookup" &&
                (row.operation.menu === menuName || menuRoleIds.includes(row.operation.roleId)),
        ) ??
            false) ||
        activePendingOps.some((item) => item.menu === menuName || menuRoleIds.includes(item.roleId))
    async function send(operation: RolePickerMemberOperation) {
        if (!connected || sendingRef.current) return
        if (operation.type === "lookup" && (pendingLookup || lookupRequested)) return
        if (operation.type !== "lookup") {
            const targetMenu = remote?.menus.find((item) => item.name === operation.menu)
            if (
                targetMenu?.mode === "single"
                    ? isMenuPending(operation.menu, targetMenu.roleIds)
                    : isRolePending(operation.roleId)
            )
                return
        }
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
            if (!mountedRef.current) return
            if (operation.type === "lookup") {
                setLookupPending((current) => (current ? { ...current, jobId: result?.jobId } : null))
            } else {
                const jobId =
                    result && typeof result === "object" && "jobId" in result
                        ? (result as { jobId?: unknown }).jobId
                        : undefined
                setPendingOps((current) => [
                    ...current,
                    {
                        jobId: typeof jobId === "string" && jobId ? jobId : undefined,
                        menu: operation.menu,
                        roleId: operation.roleId,
                        type: operation.type,
                        at: Date.now(),
                    },
                ])
            }
        } catch (cause) {
            if (!mountedRef.current) return
            if (operation.type === "lookup") setLookupPending(null)
            setNotice(requestError(cause))
        } finally {
            sendingRef.current = false
            if (mountedRef.current) setSending(false)
        }
    }
    // One lookup when the view opens without fresh roles, so the menus can show what you hold
    useEffect(() => {
        if (!remote || looked.current || !connected) return
        looked.current = true
        if (!remote.snapshot && !pendingLookup) void send({ type: "lookup" })
    }, [remote, connected])
    // Someone who comes back to the page sees the roles they have now
    const outdated = Boolean(remote && !remote.snapshot && known) && connected && !pendingLookup
    const lookAgain = useRef(() => {})
    lookAgain.current = () => {
        if (outdated && document.visibilityState === "visible") void send({ type: "lookup" })
    }
    useEffect(() => {
        const back = () => lookAgain.current()
        document.addEventListener("visibilitychange", back)
        return () => document.removeEventListener("visibilitychange", back)
    }, [])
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
    if (error)
        return (
            <p role="alert" className="notice error">
                The role picker is not available here right now. It may be turned off, or your sign-in needs a refresh
            </p>
        )
    if (!remote) return <SectionSkeleton label="Loading the role picker…" />
    const snapshot = remote.snapshot ?? known,
        refreshingRoles = pendingLookup || lookupRequested,
        checkingRoles = refreshingRoles || (connected && !snapshot && !notice && !looked.current),
        usable = connected && !sending && Boolean(snapshot?.allowed)
    // Requests come newest first. Only the last one for each role says how that role stands
    const latest = new Map<string, (typeof remote.requests)[number]>()
    for (const row of remote.requests) {
        const key = row.operation.type === "lookup" ? "" : row.operation.roleId
        if (!latest.has(key)) latest.set(key, row)
    }
    // One from an earlier visit is no news, so it stands there quietly
    const problem = (row: (typeof remote.requests)[number] | undefined) =>
        row?.state === "failed" &&
        !closed.has(row.id) &&
        !refreshingRoles && (
            <p
                className={earlier.current?.has(row.id) ? "notice" : "notice error"}
                role={earlier.current?.has(row.id) ? "status" : "alert"}
                key={row.id}
            >
                <span>
                    <strong>
                        {row.operation.type === "lookup"
                            ? "Your roles could not be checked"
                            : `${name(row.operation.roleId)} was not ${row.operation.type === "claim" ? "added" : "removed"}`}
                    </strong>
                    {row.error && <span className="pick-reason">{row.error}</span>}
                </span>
                <button type="button" className="quiet" onClick={() => close(row.id)}>
                    Close
                </button>
            </p>
        )
    return (
        <section className="pick" aria-label={title}>
            <h2 className="visually-hidden">{title}</h2>
            {!snapshot && (
                // The button below shows the same to everyone who sees it
                <p role="status" className={refreshingRoles ? "visually-hidden" : "muted"}>
                    {checkingRoles ? "Checking your current roles…" : "Your current roles are not loaded yet"}
                </p>
            )}
            {snapshot && !snapshot.allowed && (
                <p role="alert" className="notice error">
                    You cannot use the role picker in this server
                </p>
            )}
            {problem(latest.get(""))}
            {notice && (
                <p role="alert" className="notice error">
                    {notice}
                </p>
            )}
            {!remote.menus.length && <Empty title="Nothing to choose yet" />}
            {remote.menus.map((menu) => {
                const single = menu.mode === "single",
                    held = menu.roleIds.filter((id) => snapshot?.roleIds.includes(id)),
                    menuPending = single && isMenuPending(menu.name, menu.roleIds)
                return (
                    <section className="panel pick-menu" key={menu.name} aria-label={titleOf(menu)}>
                        <h3>{titleOf(menu)}</h3>
                        {menu.description && <p>{menu.description}</p>}
                        {single && held.length > 0 && (
                            <p id={`choice-${menu.name}`}>Another one replaces {held.map(name).join(", ")}</p>
                        )}
                        <ul>
                            {menu.roleIds.map((roleId) => {
                                const has = held.includes(roleId),
                                    rolePending = isRolePending(roleId)
                                return (
                                    <li key={roleId}>
                                        <button
                                            type="button"
                                            data-held={has ? "true" : undefined}
                                            data-busy={rolePending ? "true" : undefined}
                                            disabled={!usable || rolePending || menuPending}
                                            aria-label={`${has ? "Drop" : "Claim"} ${name(roleId)}`}
                                            aria-describedby={
                                                !has && single && held.length ? `choice-${menu.name}` : undefined
                                            }
                                            onClick={() =>
                                                void send({ type: has ? "drop" : "claim", menu: menu.name, roleId })
                                            }
                                        >
                                            <RoleTag role={{ name: name(roleId), color: roles.get(roleId)?.color }} />
                                            {has && !rolePending && (
                                                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                                                </svg>
                                            )}
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                        {menu.roleIds.map((roleId) => problem(latest.get(roleId)))}
                    </section>
                )
            })}
            <div className="pick-checked">
                <button
                    type="button"
                    className="quiet"
                    data-busy={refreshingRoles ? "true" : undefined}
                    disabled={!connected || sending || refreshingRoles}
                    onClick={() => void send({ type: "lookup" })}
                >
                    {refreshingRoles ? "Checking…" : "Check my roles again"}
                </button>
            </div>
        </section>
    )
}
