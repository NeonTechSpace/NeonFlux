import { titleOf } from "./form-parts"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useReducer, useRef, useState } from "react"
import type { DashboardRolePickerMember } from "@neonflux/backend/dashboard-contracts"
import type { RolePickerMemberOperation, RolePickerRoleDisplay } from "@neonflux/contracts/role-picker"
import { useClosedNotices } from "./closed-notices"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { Empty } from "./page-parts"
import { LoadProblem } from "./load-problem"
import { SectionSkeleton } from "./section-skeleton"
import { RoleTag } from "./welcome-parts"

const REQUEST_SAFETY_MS = 10_000
/** Requests that wait for the bot at once. Later choices follow as these finish */
const AT_ONCE = 25
/** After this long without an answer the page says that NeonFlux is slow */
const SLOW_MS = 8000

type Pick = { menu: string; roleId: string; on: boolean }
const queuedPick = (row: DashboardRolePickerMember["requests"][number]): Pick | undefined =>
    row.state === "queued" && row.operation.type !== "lookup"
        ? { menu: row.operation.menu, roleId: row.operation.roleId, on: row.operation.type === "claim" }
        : undefined
/**
 * The member's choices. Each one shows at once and its request goes out beside the others. The bot still decides, so a choice it refuses goes
 * back, and the page says why. Another click on a role that is on its way waits for that one, so the last choice counts
 */
function usePicks(
    remote: DashboardRolePickerMember | undefined,
    held: ReadonlySet<string>,
    connected: boolean,
    request: (operation: RolePickerMemberOperation) => Promise<string | undefined>,
    refused: (cause: unknown) => void,
) {
    // Changed outside of renders, so quick clicks never send the same choice twice
    const state = useRef<{
        wants: Map<string, Pick & { single: boolean }>
        sent: Array<Pick & { at: number; jobId?: string | undefined }>
    }>({ wants: new Map(), sent: [] })
    const [, redraw] = useReducer((count: number) => count + 1, 0),
        mounted = useRef(true)
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])
    const { wants, sent } = state.current
    // Requests of an earlier visit or another tab that still wait
    const own = new Set(sent.map((item) => item.jobId)),
        waiting = (remote?.requests ?? [])
            .filter((row) => !own.has(row.id))
            .flatMap((row) => queuedPick(row) ?? [])
            .reverse()
    useEffect(() => {
        const now = Date.now()
        // A finished request settles its choice, unless the member changed their mind meanwhile. The same update brings their new roles
        const open = sent.filter((item) => {
            const row = item.jobId ? remote?.requests.find((entry) => entry.id === item.jobId) : undefined,
                lost = !row && now - item.at >= REQUEST_SAFETY_MS
            if (row ? row.state === "queued" : !lost) return true
            if (lost || row?.state === "failed" || wants.get(item.roleId)?.on === item.on) wants.delete(item.roleId)
            return false
        })
        let changed = open.length !== sent.length
        state.current.sent = open
        if (connected && remote)
            for (const [roleId, want] of wants) {
                if (open.length >= AT_ONCE) break
                const blocks = (pick: Pick) => pick.roleId === roleId || (want.single && pick.menu === want.menu)
                if (open.some(blocks) || waiting.some(blocks)) continue
                changed = true
                if (held.has(roleId) === want.on) {
                    wants.delete(roleId)
                    continue
                }
                const item: (typeof open)[number] = { menu: want.menu, roleId, on: want.on, at: now }
                open.push(item)
                request({ type: want.on ? "claim" : "drop", menu: want.menu, roleId })
                    .then(
                        (jobId) => {
                            item.jobId = jobId
                        },
                        (cause) => {
                            state.current.sent = state.current.sent.filter((entry) => entry !== item)
                            wants.delete(roleId)
                            if (mounted.current) refused(cause)
                        },
                    )
                    .finally(() => mounted.current && redraw())
            }
        if (changed) redraw()
        if (!open.length) return
        const passed = now - Math.min(...open.map((item) => item.at)),
            next = [SLOW_MS, REQUEST_SAFETY_MS].find((ms) => ms > passed)
        const timer = next === undefined ? undefined : setTimeout(redraw, next - passed)
        return () => clearTimeout(timer)
    })
    const choices = [...waiting, ...wants.values()]
    return {
        /** Whether the page shows the role as the member's */
        shown(menu: { name: string; mode: "single" | "multi" }, roleId: string) {
            const choice = choices.findLast(
                (pick) => pick.menu === menu.name && (menu.mode === "single" || pick.roleId === roleId),
            )
            if (!choice) return held.has(roleId)
            return choice.roleId === roleId ? choice.on : !choice.on && held.has(roleId)
        },
        saving: (roleId: string) =>
            choices.some((pick) => pick.roleId === roleId) || sent.some((item) => item.roleId === roleId),
        slow: sent.some((item) => Date.now() - item.at >= SLOW_MS),
        pick(
            menu: { name: string; mode: "single" | "multi"; roleIds: readonly string[] },
            roleId: string,
            on: boolean,
        ) {
            const single = menu.mode === "single"
            if (single) for (const [other, want] of wants) if (want.menu === menu.name) wants.delete(other)
            wants.delete(roleId)
            // Taking back a choice of one that did not arrive yet returns to the choice before it: The one on its way, or the role the member has
            let next = { roleId, on }
            if (single && !on && !held.has(roleId)) {
                const going = sent.find((item) => item.menu === menu.name && item.roleId !== roleId),
                    has = menu.roleIds.find((id) => id !== roleId && held.has(id))
                if (going) next = { roleId: going.roleId, on: going.on }
                else if (has) next = { roleId: has, on: true }
            }
            wants.set(next.roleId, { menu: menu.name, single, ...next })
            redraw()
        },
    }
}

// The member view. The bot reads the member's roles in a lookup, and claims and drops go through the bot like other dashboard requests
export function RolePickerMember({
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
    const { data: remote, error } = useLiveQuery(client, dashboardApi.rolePickerMember, { sessionToken, serverId })
    const [lookupPending, setLookupPending] = useState<{
            jobId?: string | undefined
            priorSettled: ReadonlySet<string>
            priorObservedAt: number | undefined
        } | null>(null),
        [notice, setNotice] = useState("")
    const [closed, close] = useClosedNotices(),
        earlier = useRef<ReadonlySet<string>>(undefined)
    if (remote && !earlier.current) earlier.current = new Set(remote.requests.map((row) => row.id))
    // The server keeps the read roles for ten minutes. A page that is open longer goes on with the last ones it had, and each change
    // reads them again
    const [known, setKnown] = useState(remote?.snapshot ?? null)
    if (remote?.snapshot && remote.snapshot !== known) setKnown(remote.snapshot)
    const looked = useRef(false)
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
    const request = async (operation: RolePickerMemberOperation) =>
        (
            await client.mutation(dashboardApi.rolePickerRequest, {
                sessionToken,
                serverId,
                requestId: crypto.randomUUID(),
                operation,
            })
        )?.jobId
    const snapshot = remote?.snapshot ?? known,
        picks = usePicks(remote, new Set(snapshot?.roleIds), connected, request, (cause) =>
            setNotice(requestError(cause)),
        )
    async function lookUp() {
        if (!connected || pendingLookup || lookupRequested) return
        setNotice("")
        setLookupPending({
            priorSettled: new Set(
                (remote?.requests ?? [])
                    .filter((row) => row.operation.type === "lookup" && row.state !== "queued")
                    .map((row) => row.id),
            ),
            priorObservedAt: remote?.snapshot?.observedAt,
        })
        try {
            const jobId = await request({ type: "lookup" })
            if (mountedRef.current) setLookupPending((current) => (current ? { ...current, jobId } : null))
        } catch (cause) {
            if (!mountedRef.current) return
            setLookupPending(null)
            setNotice(requestError(cause))
        }
    }
    // One lookup when the view opens without fresh roles, so the menus can show what you hold
    useEffect(() => {
        if (!remote || looked.current || !connected) return
        looked.current = true
        if (!remote.snapshot && !pendingLookup) void lookUp()
    }, [remote, connected])
    // The bot tells the page about every change while the read is fresh. Someone who comes back after that sees the roles they have now
    const outdated = Boolean(remote && !remote.snapshot && known) && connected && !pendingLookup
    const lookAgain = useRef(() => {})
    lookAgain.current = () => {
        if (outdated && document.visibilityState === "visible") void lookUp()
    }
    useEffect(() => {
        const back = () => lookAgain.current()
        document.addEventListener("visibilitychange", back)
        window.addEventListener("focus", back)
        return () => {
            document.removeEventListener("visibilitychange", back)
            window.removeEventListener("focus", back)
        }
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
    const problem = error && (
        <LoadProblem>
            The role picker is not available here right now. It may be turned off, or your sign-in needs a refresh
        </LoadProblem>
    )
    if (!remote) return problem || <SectionSkeleton label="Loading the role picker…" />
    const refreshingRoles = pendingLookup || lookupRequested,
        checkingRoles = refreshingRoles || (connected && !snapshot && !notice && !looked.current),
        usable = connected && !error && Boolean(snapshot?.allowed) && !remote.rules
    // Requests come newest first. Only the last one for each role says how that role stands
    const latest = new Map<string, (typeof remote.requests)[number]>()
    for (const row of remote.requests) {
        const key = row.operation.type === "lookup" ? "" : row.operation.roleId
        if (!latest.has(key)) latest.set(key, row)
    }
    const again = (
        <button type="button" className="secondary" disabled={!connected} onClick={() => void lookUp()}>
            Try again
        </button>
    )
    // One from an earlier visit is no news, so it stands there quietly
    const failure = (row: (typeof remote.requests)[number] | undefined) =>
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
                {row.operation.type === "lookup" ? (
                    again
                ) : (
                    <button type="button" className="quiet" onClick={() => close(row.id)}>
                        Close
                    </button>
                )}
            </p>
        )
    const lookupFailed = latest.get("")?.state === "failed"
    return (
        <section className="pick" aria-label="Choose your roles">
            <h2 className="visually-hidden">Role groups</h2>
            {!snapshot && checkingRoles && (
                <p role="status" className="muted">
                    Checking your current roles…
                </p>
            )}
            {/* Nobody can pick without the roles, and a lookup that failed says so itself */}
            {!snapshot && !checkingRoles && !lookupFailed && (
                <p role="status" className="notice">
                    <span>Your current roles are not loaded yet</span>
                    {again}
                </p>
            )}
            {snapshot && !snapshot.allowed && (
                <p role="alert" className="notice error">
                    You cannot use the role picker in this server
                </p>
            )}
            {remote.rules && (
                <p role="status" className="notice">
                    <span>Accept the server rules first, then you can choose your roles</span>
                    <a
                        className="button secondary"
                        href={`https://fluxer.com/channels/${serverId}/${remote.rules.channelId}/${remote.rules.messageId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Open the rules
                    </a>
                </p>
            )}
            {problem}
            {failure(latest.get(""))}
            {notice && (
                <p role="alert" className="notice error">
                    {notice}
                </p>
            )}
            {!remote.menus.length && <Empty title="Nothing to choose yet" />}
            {remote.menus.map((menu) => {
                const single = menu.mode === "single",
                    held = menu.roleIds.filter((id) => picks.shown(menu, id))
                return (
                    <section className="panel pick-menu" key={menu.name} aria-label={titleOf(menu)}>
                        <h3>{titleOf(menu)}</h3>
                        {menu.description && <p>{menu.description}</p>}
                        {single && held.length > 0 && (
                            <p id={`choice-${menu.name}`}>Another one replaces {held.map(name).join(", ")}</p>
                        )}
                        <ul>
                            {menu.roleIds.map((roleId) => {
                                const has = held.includes(roleId)
                                return (
                                    <li key={roleId}>
                                        <button
                                            type="button"
                                            data-held={has ? "true" : undefined}
                                            data-unsaved={picks.saving(roleId) ? "true" : undefined}
                                            disabled={!usable}
                                            aria-label={`${has ? "Drop" : "Claim"} ${name(roleId)}`}
                                            aria-describedby={
                                                !has && single && held.length ? `choice-${menu.name}` : undefined
                                            }
                                            onClick={() => {
                                                setNotice("")
                                                picks.pick(menu, roleId, !has)
                                            }}
                                        >
                                            <RoleTag role={{ name: name(roleId), color: roles.get(roleId)?.color }} />
                                            {has && (
                                                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                                                </svg>
                                            )}
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                        {menu.roleIds.map((roleId) => failure(latest.get(roleId)))}
                    </section>
                )
            })}
            {picks.slow && (
                <p role="status" className="muted">
                    NeonFlux is slow right now. Your choices are on their way
                </p>
            )}
        </section>
    )
}
