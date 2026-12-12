import { type BackupChange, type BackupItemState, type BackupPreviewFailure } from "@neonflux/contracts/backup"
import { overwriteText, permissionList, permissionNames } from "@neonflux/contracts/permission-names"
import type { DashboardBackupChangedItem, DashboardBackupRestore } from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import type { ConnectionStatus } from "./live-client"
import { registerLiveCacheCleaner, useLiveQuery } from "./live-query"
import { mentionText, type MentionNames } from "./mentions"
import { useAnimatedMount } from "./neonflux-art"
import { CopyInstruction } from "./copy-instruction"
import { dmCommand } from "./dm-command"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { capital, FieldChanges } from "./change-table"

const AUTO_CHECK_COOLDOWN_MS = 60 * 1000
const REQUEST_SAFETY_MS = 10_000
const COOLDOWN_NOTICE_MS = 3_500
const lastAutoCheckByClient = new WeakMap<ConvexReactClient, Map<string, number>>()
registerLiveCacheCleaner((client) => {
    lastAutoCheckByClient.delete(client)
})

function RefreshIcon() {
    return (
        <svg className="inline-refresh-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
            <path
                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    )
}

/** Why a check failed. The commands are the owner's DM commands, which name the server when the bot serves several */
const failures = (dm: (command: string) => string): Record<BackupPreviewFailure, string> => ({
    owner: "NeonFlux found that you no longer own this server or that its DM with you is no longer private. A check you had not confirmed was removed, and a running restore stopped",
    archive: `NeonFlux could not read the archive again. Its DM message may be deleted or its attachment expired, or the recovery key changed. Send ${dm("!backup preview")} with the archive attached again`,
    key: "Backups are not configured on this bot yet. Contact the bot operator",
    refused: "This backup file is invalid or corrupted",
    error: `NeonFlux could not read the archive or the server, or could not continue a restore. Check again, or send ${dm("!backup status")} in the DM and continue there with ${dm("!backup confirm")}`,
    unanswered: "NeonFlux did not answer. Check that the bot is online, then check again",
    paused: `DEFCON 1 pauses restores, so nothing more was restored. Check again, or continue in the DM with ${dm("!backup confirm")} once DEFCON is lower`,
    expired: `The restore stopped because NeonFlux made no progress for 10 minutes. Check again, or continue in the DM with ${dm("!backup confirm")}`,
})
const itemStates: Record<BackupItemState, string> = {
    planned: "Waiting",
    reserved: "Starting",
    claimed: "In progress",
    created: "Created",
    updated: "Updated",
    deleted: "Deleted",
    skipped: "Already identical",
    conflict: "Left alone because it changed",
    blocked: "Blocked",
    failed: "Failed",
    uncertain: "Not confirmed",
}
const marks = {
    create: "+ Create",
    update: "~ Update",
    delete: "- Delete",
    skip: "= Identical",
    blocked: "! Blocked",
} as const
const familyNames: Partial<Record<string, string>> = {
    ticketCategory: "Ticket category",
    milestoneRoute: "Milestone route",
    automod: "Automod rule",
    panel: "Role panel",
    metadata: "Metadata logs",
    general: "Prefix, reply style and nickname",
    rolepicker: "Role picker",
    temproles: "Temporary role defaults",
    onboarding: "Newcomer checklist",
    alerts: "Security alerts",
    lockdown: "Lockdown exempt channels",
    antinuke: "Anti-nuke",
    helpdesk: "Help desk",
    helpdeskAnswer: "Saved answer",
    lfg: "Looking for group",
    showcase: "Showcases",
    profile: "Profiles",
    youtube: "YouTube alerts for",
    twitch: "Twitch alerts for",
    commandRule: "Command rule for",
    feeds: "Feed posts for",
    counters: "Counter channels",
    counter: "Counter in channel",
    boards: "Boards",
    board: "Board",
}
const accessNames: Partial<Record<string, string>> = {
    rolepicker: "Role picker access",
    showcase: "Showcase access",
    profile: "Profile access",
}
const plural = (count: number, word: string, words = `${word}s`) => `${count} ${count === 1 ? word : words}`
/** What an archive item is, as the bot's preview names it. Restores stay in their own server, so an archive channel's ID names the channel there while it exists */
const channelFamilies: Partial<Record<string, string>> = {
    cleanupPolicy: "Message cleanup in",
    voiceGenerator: "Voice generator",
    sticky: "Sticky message in",
}
const target = (
    item: Pick<DashboardBackupChangedItem, "category" | "family" | "sourceId" | "name"> & { order?: true },
    names?: MentionNames,
) =>
    item.order
        ? "Channel order"
        : item.category === "structure"
          ? `Channel ${item.name ?? mentionText(`<#${item.sourceId}>`, names)}`
          : item.category === "xp"
            ? `XP of ${mentionText(item.name ?? `<@${item.sourceId}>`)}`
            : channelFamilies[item.family]
              ? `${channelFamilies[item.family]} ${mentionText(`<#${item.sourceId}>`, names)}`
              : item.family === "access"
                ? (accessNames[item.sourceId] ?? `${capital(item.sourceId)} access`)
                : item.sourceId === item.family
                  ? (familyNames[item.family] ?? capital(item.family))
                  : `${familyNames[item.family] ?? capital(item.family)} ${item.sourceId}`
function Changes({ changes, names }: { changes: BackupChange[]; names?: MentionNames | undefined }) {
    const fields = changes.flatMap((x) => (x.kind === "field" ? [x] : [])),
        overwrites = changes.flatMap((x) => (x.kind === "overwrite" ? [x] : []))
    return (
        <>
            {fields.length > 0 && <FieldChanges fields={fields} names={names} />}
            {overwrites.length > 0 && (
                <ul className="restore-permissions">
                    {overwrites.map((x) => {
                        const who = mentionText(x.type === "role" ? `<@&${x.id}>` : `<@${x.id}>`, names)
                        return (
                            <li key={x.id}>
                                <strong>Permissions for {who}</strong>
                                {x.dropped ? (
                                    <p>
                                        The {x.type} is gone, so this is not restored. The archive had:{" "}
                                        {overwriteText(x.before)}
                                    </p>
                                ) : (
                                    <>
                                        <p>Before: {overwriteText(x.before)}</p>
                                        <p>After: {overwriteText(x.after)}</p>
                                    </>
                                )}
                                {permissionNames(x.gain).length > 0 && (
                                    <p>Added allows or lifted denies: {permissionList(x.gain)}</p>
                                )}
                            </li>
                        )
                    })}
                </ul>
            )}
        </>
    )
}
const stateBadgeActions: Partial<Record<BackupItemState, "create" | "update" | "delete" | "blocked" | "matched">> = {
    created: "create",
    updated: "update",
    deleted: "delete",
    skipped: "matched",
    conflict: "blocked",
    blocked: "blocked",
    failed: "blocked",
}
function Row({
    item,
    index,
    names,
    confirmed,
}: {
    item: DashboardBackupChangedItem
    index: number
    names?: MentionNames | undefined
    confirmed: boolean
}) {
    const label = item.disposition === "skip" && item.reason ? "= Left alone" : marks[item.disposition]
    const action = item.disposition === "skip" ? "matched" : item.disposition
    return (
        <li className={`restore-row ${item.disposition}`} style={{ "--i": index } as CSSProperties}>
            <div className="restore-head">
                <strong>{target(item, names)}</strong>
                <span className="restore-badge" data-action={action}>
                    {label}
                </span>
                {item.gain && <span className="restore-badge strong">More than now</span>}
                {item.on && <span className="restore-badge strong">Turns on</span>}
                {confirmed && (
                    <span className="restore-badge" data-action={stateBadgeActions[item.state]}>
                        {itemStates[item.state]}
                    </span>
                )}
            </div>
            {item.reason && <p>{mentionText(item.reason, names)}</p>}
            {item.warning && <p>{mentionText(item.warning, names)}</p>}
            {item.disposition !== "delete" && <Changes changes={item.changes} names={names} />}
        </li>
    )
}

/** The owner's latest restore check: what restoring would change, what needs a look first, and the button that confirms exactly this check */
export function BackupSection({
    client,
    sessionToken,
    serverId,
    catalog,
    connected,
    connectionStatus,
    multi = false,
}: SectionProps) {
    const dm = (command: string) => dmCommand(command, serverId, multi)
    const { data, error, fresh } = useLiveQuery(client, dashboardApi.backupRestore, { sessionToken, serverId })
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = status === "connecting" || status === "reconnecting"
    const sessionKey = sessionIdentity(sessionToken)
    const scopeKey = `${sessionKey}:${serverId}`
    const [failed, setFailed] = useState(false),
        [wait, setWait] = useState(0),
        [requesting, setRequesting] = useState<{
            priorState: DashboardBackupRestore["state"] | undefined
            priorCreatedAt: number | undefined
            priorMatch: boolean | undefined
        } | null>(null),
        [confirmFailed, setConfirmFailed] = useState(false),
        [confirming, setConfirming] = useState(false),
        [actionFailed, setActionFailed] = useState(""),
        [forgetting, setForgetting] = useState(false),
        [reconcilingAction, setReconcilingAction] = useState(false),
        [identical, setIdentical] = useState(false),
        [cursors, setCursors] = useState<string[]>([]),
        askedForRef = useRef<string | undefined>(undefined),
        requestTokenRef = useRef(0),
        quietRequestTokenRef = useRef(0),
        requestInFlightRef = useRef(false),
        actionInFlightRef = useRef(false),
        actionTokenRef = useRef(0),
        actionPlanIdRef = useRef<string | null>(null),
        mountedRef = useRef(true),
        prevScopeRef = useRef(scopeKey)
    const [retainedPage, setRetainedPage] = useState<{
        planId: string
        pageKey: string
        items: DashboardBackupChangedItem[]
    }>()
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            requestInFlightRef.current = false
            actionInFlightRef.current = false
            actionTokenRef.current++
            actionPlanIdRef.current = null
        }
    }, [])
    useEffect(() => {
        if (prevScopeRef.current === scopeKey) return
        prevScopeRef.current = scopeKey
        requestTokenRef.current++
        quietRequestTokenRef.current++
        actionTokenRef.current++
        requestInFlightRef.current = false
        actionInFlightRef.current = false
        actionPlanIdRef.current = null
        setRequesting(null)
        setConfirming(false)
        setForgetting(false)
        setReconcilingAction(false)
        setConfirmFailed(false)
        setActionFailed("")
        setRetainedPage(undefined)
        setWait(0)
        setFailed(false)
    }, [scopeKey])
    const waitPresence = useAnimatedMount(wait > 0, 220)
    const actionFailedPresence = useAnimatedMount(Boolean(actionFailed), 220)
    const lastActionFailedRef = useRef("")
    if (actionFailed) lastActionFailedRef.current = actionFailed
    else if (!actionFailedPresence.mounted) lastActionFailedRef.current = ""
    const confirmFailedPresence = useAnimatedMount(confirmFailed, 220)
    const plan = data?.plan ?? null,
        planId = plan?.planId
    const queued = data?.state === "queued"
    const busy =
        queued ||
        data?.state === "running" ||
        data?.state === "waiting" ||
        (data?.plan?.building === true && data.state !== "failed")
    const checking = requesting !== null || queued
    const liveBusyRef = useRef(busy)
    liveBusyRef.current = busy
    const liveBaselineRef = useRef({
        priorState: data?.state,
        priorCreatedAt: plan?.createdAt,
        priorMatch: plan?.match,
    })
    liveBaselineRef.current = {
        priorState: data?.state,
        priorCreatedAt: plan?.createdAt,
        priorMatch: plan?.match,
    }
    useEffect(() => {
        if (wait === 0) return
        const timer = setTimeout(() => setWait(0), COOLDOWN_NOTICE_MS)
        return () => clearTimeout(timer)
    }, [wait])
    useEffect(() => {
        if (!requesting) return
        if (
            queued ||
            data === null ||
            (data !== undefined && data.state !== requesting.priorState) ||
            (plan?.createdAt !== undefined && plan.createdAt !== requesting.priorCreatedAt) ||
            (plan?.match !== undefined && plan.match !== requesting.priorMatch)
        ) {
            requestInFlightRef.current = false
            setRequesting(null)
        }
    }, [requesting, queued, data, plan?.createdAt, plan?.match])
    useEffect(() => {
        if (!requesting) return
        const timer = setTimeout(() => {
            requestInFlightRef.current = false
            setRequesting(null)
        }, REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [requesting])
    // Clear latched plan actions once the live subscription reflects confirmation, plan removal, or running work
    useEffect(() => {
        if (!confirming) return
        if (
            plan?.confirmedAt !== undefined ||
            !plan ||
            (actionPlanIdRef.current !== null && plan.planId !== actionPlanIdRef.current) ||
            busy
        ) {
            actionInFlightRef.current = false
            actionPlanIdRef.current = null
            setConfirming(false)
        }
    }, [confirming, plan, busy])
    useEffect(() => {
        if (!forgetting) return
        if (!plan || (actionPlanIdRef.current !== null && plan.planId !== actionPlanIdRef.current) || busy) {
            actionInFlightRef.current = false
            actionPlanIdRef.current = null
            setForgetting(false)
        }
    }, [forgetting, plan, busy])
    useEffect(() => {
        if (!reconcilingAction) return
        if (busy || !plan || (actionPlanIdRef.current !== null && plan.planId !== actionPlanIdRef.current)) {
            actionInFlightRef.current = false
            actionPlanIdRef.current = null
            setReconcilingAction(false)
        }
    }, [reconcilingAction, busy, plan])
    useEffect(() => {
        if (!confirming && !forgetting && !reconcilingAction) return
        const token = actionTokenRef.current
        const timer = setTimeout(() => {
            if (!mountedRef.current || token !== actionTokenRef.current) return
            actionInFlightRef.current = false
            actionPlanIdRef.current = null
            setConfirming(false)
            setForgetting(false)
            setReconcilingAction(false)
        }, REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [confirming, forgetting, reconcilingAction])
    // Manual clicks show Checking on Frame 0 and calm cooldown feedback if skipped
    const request = useCallback(
        (match?: boolean): Promise<boolean> => {
            if (!connected || liveBusyRef.current || requestInFlightRef.current || actionInFlightRef.current)
                return Promise.resolve(false)
            requestInFlightRef.current = true
            setRequesting(liveBaselineRef.current)
            setWait(0)
            const token = ++requestTokenRef.current
            setFailed(false)
            return client
                .mutation(dashboardApi.requestBackupRestore, {
                    sessionToken,
                    serverId,
                    ...(match !== undefined ? { match } : {}),
                })
                .then((result) => {
                    if (!mountedRef.current || token !== requestTokenRef.current) return Boolean(result)
                    if (result === false) {
                        requestInFlightRef.current = false
                        setRequesting(null)
                        if (!liveBusyRef.current) setWait((n) => n + 1)
                    }
                    return Boolean(result)
                })
                .catch(() => {
                    if (!mountedRef.current || token !== requestTokenRef.current) return false
                    requestInFlightRef.current = false
                    setRequesting(null)
                    setFailed(true)
                    return false
                })
        },
        [client, sessionToken, serverId, connected],
    )
    // Opening the page asks quietly for a fresh read, unless a check ran within the last minute or the plan shown is a restore that started
    useEffect(() => {
        if (!connected || !fresh || !data) return
        if (askedForRef.current === scopeKey) return
        askedForRef.current = scopeKey
        if (requestInFlightRef.current || actionInFlightRef.current) return
        if (plan?.confirmedAt !== undefined) return
        if (
            data.state === "queued" ||
            data.state === "running" ||
            data.state === "waiting" ||
            (plan?.building && data.state !== "failed")
        )
            return
        const now = Date.now()
        if (data.state !== "failed") {
            if (plan && now - plan.createdAt < AUTO_CHECK_COOLDOWN_MS) return
            const seen = lastAutoCheckByClient.get(client)?.get(scopeKey)
            if (seen !== undefined && now - seen < AUTO_CHECK_COOLDOWN_MS) return
        }
        requestInFlightRef.current = true
        const quietToken = ++quietRequestTokenRef.current
        const manualToken = requestTokenRef.current
        setFailed(false)
        void client
            .mutation(dashboardApi.requestBackupRestore, { sessionToken, serverId })
            .then((result) => {
                if (
                    mountedRef.current &&
                    quietToken === quietRequestTokenRef.current &&
                    manualToken === requestTokenRef.current
                ) {
                    requestInFlightRef.current = false
                }
                if (!result) return
                let clientMap = lastAutoCheckByClient.get(client)
                if (!clientMap) {
                    clientMap = new Map()
                    lastAutoCheckByClient.set(client, clientMap)
                }
                clientMap.set(scopeKey, Date.now())
            })
            .catch(() => {
                if (
                    !mountedRef.current ||
                    quietToken !== quietRequestTokenRef.current ||
                    manualToken !== requestTokenRef.current
                )
                    return
                requestInFlightRef.current = false
                setFailed(true)
            })
    }, [connected, fresh, data, plan, client, scopeKey, sessionToken, serverId])
    // A new check is a new list
    useEffect(() => setCursors([]), [planId, identical])
    // Nothing else shows the section again when a check reaches its confirmation cutoff, so a timer turns the button off then
    const [cutoffState, setCutoffState] = useState<{ before: number | undefined; tick: number }>({
            before: undefined,
            tick: 0,
        }),
        confirmBefore = plan?.confirmedAt === undefined ? plan?.confirmBefore : undefined
    useEffect(() => {
        if (confirmBefore === undefined) return
        const remaining = confirmBefore - Date.now()
        if (remaining <= 0) return
        const rearm = cutoffState.before === confirmBefore
        const timer = setTimeout(
            () => setCutoffState((prev) => ({ before: confirmBefore, tick: prev.tick + 1 })),
            rearm ? remaining + 50 : remaining,
        )
        return () => clearTimeout(timer)
    }, [confirmBefore, cutoffState])
    const page = useLiveQuery(
        client,
        dashboardApi.backupItems,
        planId ? { sessionToken, serverId, planId, identical, cursor: cursors.at(-1) ?? null } : undefined,
    )
    const pageKey = `${planId ?? ""}:${identical}:${cursors.length}`
    if (planId && page.current && page.data) {
        if (
            retainedPage?.planId !== planId ||
            retainedPage.pageKey !== pageKey ||
            retainedPage.items !== page.data.items
        ) {
            setRetainedPage({ planId, pageKey, items: page.data.items })
        }
    }
    const samePlanRetained = retainedPage?.planId === planId ? retainedPage : undefined
    const items = page.current ? page.data?.items : samePlanRetained?.items
    const renderedPageKey = page.current ? pageKey : (samePlanRetained?.pageKey ?? pageKey)
    const next = page.current ? page.data?.nextCursor : undefined
    const pageLoading = Boolean(planId) && !page.current && !page.error
    const [showPageDim, setShowPageDim] = useState(false)
    useEffect(() => {
        if (!pageLoading || items === undefined) {
            setShowPageDim(false)
            return
        }
        const timer = window.setTimeout(() => setShowPageDim(true), 150)
        return () => window.clearTimeout(timer)
    }, [pageLoading, items !== undefined, pageKey])
    const confirm = () => {
        if (!plan || !connected || liveBusyRef.current || requestInFlightRef.current || actionInFlightRef.current)
            return
        actionInFlightRef.current = true
        actionPlanIdRef.current = plan.planId
        const token = ++actionTokenRef.current
        setConfirming(true)
        setConfirmFailed(false)
        client
            .mutation(dashboardApi.confirmBackupRestore, {
                sessionToken,
                serverId,
                planId: plan.planId,
                planHash: plan.planHash,
            })
            .catch(() => {
                if (!mountedRef.current || token !== actionTokenRef.current) return
                actionInFlightRef.current = false
                actionPlanIdRef.current = null
                setConfirming(false)
                setConfirmFailed(true)
            })
    }
    const forget = () => {
        if (!plan || !connected || liveBusyRef.current || requestInFlightRef.current || actionInFlightRef.current)
            return
        actionInFlightRef.current = true
        actionPlanIdRef.current = plan.planId
        const token = ++actionTokenRef.current
        setForgetting(true)
        setActionFailed("")
        client
            .mutation(dashboardApi.forgetBackupRestore, {
                sessionToken,
                serverId,
                planId: plan.planId,
                planHash: plan.planHash,
            })
            .catch(() => {
                if (!mountedRef.current || token !== actionTokenRef.current) return
                actionInFlightRef.current = false
                actionPlanIdRef.current = null
                setForgetting(false)
                setActionFailed("This check could not be forgotten. Wait for running or unconfirmed items to settle")
            })
    }
    const reconcile = () => {
        if (!plan || !connected || liveBusyRef.current || requestInFlightRef.current || actionInFlightRef.current)
            return
        actionInFlightRef.current = true
        actionPlanIdRef.current = plan.planId
        const token = ++actionTokenRef.current
        setReconcilingAction(true)
        setActionFailed("")
        setWait(0)
        client
            .mutation(dashboardApi.reconcileBackupRestore, {
                sessionToken,
                serverId,
                planId: plan.planId,
                planHash: plan.planHash,
            })
            .then((result) => {
                if (!mountedRef.current || token !== actionTokenRef.current) return
                if (!result) {
                    actionInFlightRef.current = false
                    actionPlanIdRef.current = null
                    setReconcilingAction(false)
                    if (!liveBusyRef.current) setWait((n) => n + 1)
                }
            })
            .catch(() => {
                if (!mountedRef.current || token !== actionTokenRef.current) return
                actionInFlightRef.current = false
                actionPlanIdRef.current = null
                setReconcilingAction(false)
                setActionFailed("Could not start reconciling unconfirmed channels. Check again")
            })
    }
    const controlsDisabled = busy || checking || confirming || forgetting || reconcilingAction || !connected
    const uncertainCount = plan?.states.uncertain ?? 0
    const forgettable =
        Boolean(plan) &&
        !plan?.building &&
        (plan?.states.reserved ?? 0) === 0 &&
        (plan?.states.claimed ?? 0) === 0 &&
        uncertainCount === 0
    const counts = plan?.counts,
        changes = counts ? counts.create + counts.update : 0,
        deletes = counts?.delete ?? 0,
        confirmed = plan?.confirmedAt !== undefined,
        now = Date.now()
    const blocker =
        plan &&
        (busy
            ? "NeonFlux is working on this"
            : data?.state === "failed"
              ? "The last check failed. Check again first"
              : now >= plan.confirmBefore
                ? "This check expired. Check again first"
                : changes + deletes === 0
                  ? "Nothing here can be restored"
                  : !connected
                    ? "Waiting for the connection"
                    : null)
    const attention = plan && [
        ...(plan.counts.blocked
            ? [["Blocked", `${plural(plan.counts.blocked, "item")} will not run. Each row says why and how to fix it`]]
            : []),
        ...(deletes
            ? [
                  [
                      "Deletes",
                      `${plural(deletes, "channel or category", "channels and categories")} will be deleted with ${deletes === 1 ? "its" : "their"} messages. This cannot be undone`,
                  ],
              ]
            : []),
        ...(plan.gain.items
            ? [
                  [
                      "More permission",
                      `${plural(plan.gain.items, "change")} grant${plan.gain.items === 1 ? "s" : ""} more than the server has now: ${permissionNames(plan.gain.bits).join(", ")}`,
                  ],
              ]
            : []),
        ...(plan.turnsOn.length ? [["Turns on", plan.turnsOn.map((item) => target(item, catalog)).join(", ")]] : []),
        ...(plan.warned
            ? [
                  [
                      "Warnings",
                      `${plural(plan.warned, "item")} ha${plan.warned === 1 ? "s" : "ve"} a warning, such as messages ${plan.warned === 1 ? "it deletes or posts" : "they delete or post"}, as the rows say`,
                  ],
              ]
            : []),
    ]
    const unfinished = plan ? plan.itemCount - plan.settled : 0
    return (
        <div className="role-section" data-connecting={!connected && isConnecting ? "true" : undefined}>
            <section className="panel" aria-labelledby="backup-title">
                <h2 id="backup-title">Backup restore</h2>
                <p className="muted">
                    Preview and restore your latest backup archive. Only the server owner who created it can view or
                    restore it
                </p>
                <details open={!plan}>
                    <summary>Get an encrypted backup or check an archive</summary>
                    <ol>
                        <li>
                            DM NeonFlux to create a backup, or skip this step for an existing archive
                            <CopyInstruction
                                label="Copy export command"
                                text={dm("!backup export config xp structure")}
                            />
                        </li>
                        <li>
                            Attach all parts of the archive to one DM with this command
                            <CopyInstruction label="Copy preview command" text={dm("!backup preview")} />
                        </li>
                        <li>
                            Return to Backup restore on server {serverId} and check the archive ID and changes before
                            confirming
                        </li>
                    </ol>
                </details>
                {waitPresence.mounted && (
                    <div
                        className="notice-collapse"
                        data-state={waitPresence.state}
                        aria-hidden={waitPresence.isClosing || undefined}
                        inert={waitPresence.isClosing ? true : undefined}
                        onTransitionEnd={waitPresence.onTransitionEnd}
                    >
                        <div className="notice-collapse-inner">
                            <p className="notice" role="status">
                                Checked just now
                            </p>
                        </div>
                    </div>
                )}
                {(failed || error) && (
                    <p className="notice error" role="alert">
                        The check could not be loaded. Refresh your sign-in or try again
                    </p>
                )}
                {data === undefined ? (
                    !error && <SectionSkeleton inline variant="cards" label="Loading…" />
                ) : data === null ? (
                    <p className="muted" role="status">
                        No check yet
                    </p>
                ) : (
                    <>
                        {data.state === "queued" && (
                            <p role="status">
                                {data.reconciling
                                    ? "Asking NeonFlux to check unconfirmed channels…"
                                    : "Asking NeonFlux to read the archive and the server again…"}
                            </p>
                        )}
                        {plan?.building && data.state !== "failed" && (
                            <p role="status">
                                Building the check. NeonFlux compares the archive with the server part by part…
                            </p>
                        )}
                        {data.state === "failed" && data.failure && (
                            <p className="notice error" role="alert">
                                {failures(dm)[data.failure]}
                            </p>
                        )}
                        {plan && counts && attention && (
                            <>
                                <p>
                                    Archive {plan.backupId}, checked {localTime(plan.createdAt)}
                                </p>
                                <ul className="restore-counts" aria-label="Changes by kind">
                                    {counts.create > 0 && <li>{counts.create} to create</li>}
                                    {counts.update > 0 && <li>{counts.update} to update</li>}
                                    {counts.delete > 0 && <li>{counts.delete} to delete</li>}
                                    {counts.blocked > 0 && <li>{counts.blocked} blocked</li>}
                                    {counts.skip > 0 && <li>{counts.skip} identical or left alone</li>}
                                    {plan.itemCount === 0 && <li>Nothing to restore</li>}
                                </ul>
                                {attention.length > 0 && (
                                    <div className="notice restore-attention" role="status">
                                        <h3>Restore warnings</h3>
                                        <ul>
                                            {attention.map(([name, text]) => (
                                                <li key={name}>
                                                    <strong>{name}:</strong> {text}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                                <label>
                                    <input
                                        type="checkbox"
                                        className="confirm-check"
                                        checked={plan.match}
                                        disabled={controlsDisabled}
                                        onChange={(event) => void request(event.target.checked)}
                                    />
                                    <span>
                                        Match fully
                                        <span className="field-help">
                                            Also delete the channels and categories that the archive does not hold.
                                            Changing this makes a new check
                                        </span>
                                    </span>
                                </label>
                                <div className="actions">
                                    <button
                                        type="button"
                                        className="secondary"
                                        data-refreshing={checking ? "true" : undefined}
                                        disabled={controlsDisabled}
                                        onClick={() => void request()}
                                    >
                                        <RefreshIcon />
                                        <span>{checking ? "Checking…" : "Check again"}</span>
                                    </button>
                                    {uncertainCount > 0 && (
                                        <button
                                            type="button"
                                            className="secondary"
                                            data-saving={reconcilingAction ? "true" : undefined}
                                            disabled={controlsDisabled}
                                            onClick={reconcile}
                                        >
                                            Check unconfirmed channels
                                        </button>
                                    )}
                                    {forgettable && (
                                        <button
                                            type="button"
                                            className="secondary"
                                            data-saving={forgetting ? "true" : undefined}
                                            disabled={controlsDisabled}
                                            onClick={forget}
                                        >
                                            Forget check
                                        </button>
                                    )}
                                </div>
                                {actionFailedPresence.mounted && (actionFailed || lastActionFailedRef.current) && (
                                    <div
                                        className="notice-collapse"
                                        data-state={actionFailedPresence.state}
                                        aria-hidden={actionFailedPresence.isClosing || undefined}
                                        inert={actionFailedPresence.isClosing ? true : undefined}
                                        onTransitionEnd={actionFailedPresence.onTransitionEnd}
                                    >
                                        <div className="notice-collapse-inner">
                                            <p className="notice error" role="alert">
                                                {actionFailed || lastActionFailedRef.current}
                                            </p>
                                        </div>
                                    </div>
                                )}
                            </>
                        )}
                        {!plan && (
                            <div className="actions">
                                <button
                                    type="button"
                                    className="secondary"
                                    data-refreshing={checking ? "true" : undefined}
                                    disabled={controlsDisabled}
                                    onClick={() => void request()}
                                >
                                    <RefreshIcon />
                                    <span>{checking ? "Checking…" : "Check again"}</span>
                                </button>
                            </div>
                        )}
                    </>
                )}
            </section>
            {plan && (
                <section className="panel" aria-labelledby="restore-changes-title">
                    <h2 id="restore-changes-title">Changes</h2>
                    <p className="muted">Problems come first, then updates and creations</p>
                    {items === undefined ? (
                        <SectionSkeleton inline variant="table" label="Loading…" />
                    ) : (
                        <ol
                            key={renderedPageKey}
                            className="restore-list"
                            data-loading={showPageDim ? "true" : undefined}
                        >
                            {items.map((item, index) => (
                                <Row
                                    key={item.itemNo}
                                    item={item}
                                    index={index}
                                    names={catalog}
                                    confirmed={confirmed}
                                />
                            ))}
                        </ol>
                    )}
                    {items?.length === 0 && <p>Nothing to list. Identical items are hidden</p>}
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={cursors.length === 0 || pageLoading}
                            onClick={() => setCursors((prev) => prev.slice(0, -1))}
                        >
                            Previous
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={!next}
                            onClick={() => next && setCursors((prev) => [...prev, next])}
                        >
                            Next
                        </button>
                        {plan.counts.skip > 0 && (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={identical}
                                    onChange={(event) => setIdentical(event.target.checked)}
                                />
                                Show {plan.counts.skip} identical or left alone
                            </label>
                        )}
                    </div>
                </section>
            )}
            {plan && (
                <section className="panel" aria-labelledby="restore-title">
                    <h2 id="restore-title">Restore</h2>
                    {confirmed ? (
                        <>
                            <p role="status">
                                Restore started {localTime(plan.confirmedAt!)}: {plan.settled} of {plan.itemCount} items
                                finished
                                {data?.state === "waiting" && ". Waiting to confirm channel updates"}
                            </p>
                            {plan.itemCount > 0 && (
                                <div className="restore-progress-bar" aria-hidden="true">
                                    <span
                                        style={{
                                            width: `${Math.min(100, Math.round((plan.settled / plan.itemCount) * 100))}%`,
                                        }}
                                    />
                                </div>
                            )}
                            {!busy && (
                                <p>
                                    {Object.entries(itemStates)
                                        .filter(([state]) => plan.states[state as BackupItemState])
                                        .map(([state, name]) => `${name} ${plan.states[state as BackupItemState]}`)
                                        .join(", ")}
                                    {unfinished > 0
                                        ? `. ${plural(unfinished, "item")} not finished or not confirmed. Check again to compare with the server`
                                        : ". Check again to compare with the server"}
                                </p>
                            )}
                        </>
                    ) : (
                        <>
                            <p>
                                This runs exactly the check above. Nothing is undone automatically, so read what is
                                listed first
                            </p>
                            <div className="actions">
                                <button
                                    type="button"
                                    className={deletes > 0 ? "danger-button" : undefined}
                                    data-saving={confirming ? "true" : undefined}
                                    disabled={blocker !== null || controlsDisabled}
                                    onClick={confirm}
                                >
                                    {changes + deletes === 0
                                        ? "Nothing to restore"
                                        : `${[
                                              ...(changes ? [`Restore ${plural(changes, "change")}`] : []),
                                              ...(deletes
                                                  ? [
                                                        `${changes ? "and delete" : "Delete"} ${plural(deletes, "channel or category", "channels and categories")}`,
                                                    ]
                                                  : []),
                                          ].join(" ")}`}
                                </button>
                                {blocker && <span className="muted">{blocker}</span>}
                            </div>
                        </>
                    )}
                    {confirmFailedPresence.mounted && (
                        <div
                            className="notice-collapse"
                            data-state={confirmFailedPresence.state}
                            aria-hidden={confirmFailedPresence.isClosing || undefined}
                            inert={confirmFailedPresence.isClosing ? true : undefined}
                            onTransitionEnd={confirmFailedPresence.onTransitionEnd}
                        >
                            <div className="notice-collapse-inner">
                                <p className="notice error" role="alert">
                                    The restore did not start. The check may be out of date. Check again
                                </p>
                            </div>
                        </div>
                    )}
                </section>
            )}
        </div>
    )
}
