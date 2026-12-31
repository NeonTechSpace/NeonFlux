import { isId } from "@neonflux/contracts/common"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { notVerifiedCard, verificationLinkCard } from "@neonflux/contracts/member-notices"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    ROLES_AUTOROLES,
    ROLES_RESERVATIONS,
    VERIFICATION_KICK_HOURS,
    VERIFICATION_KICK_HOURS_MAX,
    type RolesPanel,
    type RolesSettings,
} from "@neonflux/contracts/roles"
import type {
    DashboardCatalog,
    DashboardOverviewState,
    DashboardRolesView,
    DashboardRoleOperation,
} from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import { clearRowDrafts, hasRowDraft, useDraftScope, useDraftVersion } from "./drafts"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { RequestNotices } from "./job-status"
import { DirectMessage, useDrafted, useServerName } from "./member-view"
import { Item, Items } from "./page-parts"
import { Adder, Fold, plainName, titleOf } from "./form-parts"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormSaveResult, FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { SectionSkeleton } from "./section-skeleton"
import { MemberField, NumberField } from "./configuration-fields"
import { freeName, nameFrom } from "./configuration-values"
import { requestError } from "./request-error"
import { selectableRoles } from "./catalog-options"
import { LoadProblem } from "./load-problem"
import { VerificationMembers } from "./verification-members"
import {
    PanelFields,
    panelPatch,
    panelPublication,
    panelValues,
    panelWords,
    parseIds,
    parseMappings,
    postedInPlace,
    useRowKeys,
    type PanelKind,
} from "./role-panel"

const PANELS = 50

type RoleSection = "reaction" | "autorole" | "verification"
interface Props {
    turnstileSiteConfigured?: boolean
    section: RoleSection
    remote: DashboardRolesView
    sessionToken: string
    client: ConvexReactClient
    connected: boolean
    fresh?: boolean | undefined
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
    replyStyle?: "embed" | "text" | undefined
}
/** Reaction roles, autorole and verification share one live view of the server's role settings */
export function RolesSection(props: SectionProps & { section: RoleSection }) {
    const { client, sessionToken, serverId } = props,
        { data: remote, error, fresh } = useLiveQuery(client, dashboardApi.roles, { sessionToken, serverId }),
        // Newcomers get direct messages, whose preview looks as the server chose
        general = useLiveQuery(
            client,
            dashboardApi.general,
            props.section === "verification" ? { sessionToken, serverId } : undefined,
        )
    return (
        <>
            {error && <LoadProblem>The role settings could not be loaded. Unsaved changes are kept</LoadProblem>}
            {remote ? (
                <RoleSettings
                    section={props.section}
                    replyStyle={general.data?.replyStyle}
                    turnstileSiteConfigured={props.turnstileSiteConfigured === true}
                    remote={remote}
                    sessionToken={sessionToken}
                    client={client}
                    connected={props.connected && !error}
                    fresh={fresh}
                    catalog={props.catalog}
                    catalogLoading={props.catalogLoading}
                    catalogError={props.catalogError}
                />
            ) : (
                !error && <SectionSkeleton label="Loading role settings…" />
            )}
        </>
    )
}
type RoleReservation = NonNullable<RolesSettings["reservations"]>[number]
function parseReservations(text: string): RoleReservation[] {
    const rows = JSON.parse(text) as RoleReservation[]
    if (rows.length > ROLES_RESERVATIONS)
        throw new FormInputError(`Up to ${ROLES_RESERVATIONS} people can have roles of their own`)
    const users = new Set<string>()
    return rows.map((row) => {
        const userId = row.userId.trim()
        if (!isId(userId)) throw new FormInputError("Each person needs a valid member ID")
        if (users.has(userId)) throw new FormInputError("Each person can be listed once")
        users.add(userId)
        const roleIds = parseIds(JSON.stringify(row.roleIds))
        if (!roleIds.length) throw new FormInputError("Choose at least one role for each person")
        return { userId, roleIds }
    })
}
/** How each form value maps to the setting the backend stores, and how it is read back from the form */
const roleFields: Record<
    RoleSection,
    Record<string, { setting: string; read: (value: FormValues[string]) => unknown }>
> = {
    reaction: { enabled: { setting: "panelsEnabled", read: Boolean } },
    autorole: {
        enabled: { setting: "autoroleEnabled", read: Boolean },
        humansOnly: { setting: "humansOnly", read: Boolean },
        roleIds: { setting: "autoroleIds", read: (value) => parseIds(String(value), ROLES_AUTOROLES) },
        reservations: { setting: "reservations", read: (value) => parseReservations(String(value)) },
    },
    verification: {
        enabled: { setting: "verificationEnabled", read: Boolean },
        turnstile: { setting: "turnstileEnabled", read: Boolean },
        kick: { setting: "verificationKickEnabled", read: Boolean },
        hours: { setting: "verificationKickHours", read: Number },
    },
}
/** The settings a form changed, with the value each had when the form was opened */
function settingsPatch(draft: FormValues, section: RoleSection, meta: FormSaveMeta) {
    const patch: Record<string, unknown> = {},
        expectedBase: Record<string, unknown> = {},
        all = Object.fromEntries(
            Object.entries(draft).map(([key, value]) => [key, roleFields[section][key]!.read(value)]),
        )
    if (
        section === "autorole" &&
        new Set([
            ...((all.roleIds as string[] | undefined) ?? []),
            ...((all.reservations as RoleReservation[] | undefined) ?? []).flatMap((row) => row.roleIds),
        ]).size > 1000
    )
        throw new FormInputError("Choose up to one thousand distinct roles for newcomers and reserved people together")
    for (const key of meta.dirtyKeys) {
        const { setting, read } = roleFields[section][key]!,
            base = read(meta.baseValues[key]!)
        if (JSON.stringify(all[key]) === JSON.stringify(base)) continue
        patch[setting] = all[key]
        expectedBase[setting] = base
    }
    if (!Object.keys(patch).length) throw new FormInputError("These values match the current settings")
    return { patch: patch as Extract<DashboardRoleOperation, { type: "settings" }>["patch"], expectedBase }
}

const WITHDRAWAL_SAFETY_MS = 10_000

export function RoleSettings(props: Props) {
    const { section, remote, sessionToken, client, connected, fresh = true } = props
    const scope = useDraftScope(),
        drafts = useDraftVersion()
    const requestRefs = useRef(new Map<string, { key: string; id: string }>())
    const { settings, panels: livePanels, revision } = remote.roles,
        // The page shows a running removal of its own, and other changes need not wait until every member was gone through
        jobs = remote.roles.jobs.map((job) =>
            job.state === "configured" && /-(?:retire|delete)$/.test(job.subject?.type ?? "")
                ? { ...job, background: true }
                : job,
        )
    // Cloudflare is a choice only where the host set it up. Without a secret the web check runs alone and nothing is missing
    const turnstile =
        (remote.roles.turnstile ?? "off") === "off"
            ? "off"
            : remote.roles.turnstile === "ready" && props.turnstileSiteConfigured
              ? "ready"
              : "broken"
    const [remembered, setRemembered] = useState({ source: livePanels, drafts, panels: livePanels })
    const currentNames = new Set(livePanels.map((panel) => panel.name))
    // A panel removed elsewhere stays while its form holds an unsaved draft, and goes when the draft ends
    const missing = remembered.panels.filter(
        (panel) => !currentNames.has(panel.name) && hasRowDraft(scope, panelRow(panel)),
    )
    const panels = [...livePanels, ...missing]
    if (remembered.source !== livePanels || remembered.drafts !== drafts)
        setRemembered({ source: livePanels, drafts, panels })
    const missingNames = new Set(missing.map((panel) => panel.name))
    const [postNew, setPostNew] = useState(false)
    const verification = livePanels.find((panel) => panel.kind === "verification")
    async function queue(
        formKey: string,
        operation: DashboardRoleOperation,
        expectedRevision: number,
        publication?: { channelId: string; content: PublishingContent; edit?: true },
        expectedBase?: Record<string, unknown>,
        expectedFieldRevs?: Record<string, number>,
    ): Promise<FormSaveResult> {
        const key = JSON.stringify({ section, expectedRevision, operation, publication: publication ?? null })
        const existing = requestRefs.current.get(formKey)
        const entry = existing?.key === key ? existing : { key, id: crypto.randomUUID() }
        requestRefs.current.set(formKey, entry)
        const result = await client.action(dashboardApi.queueRole, {
            sessionToken,
            serverId: remote.serverId,
            section,
            requestId: entry.id,
            expectedRevision,
            operation,
            ...(expectedBase && Object.keys(expectedBase).length ? { expectedBase } : {}),
            ...(expectedFieldRevs && Object.keys(expectedFieldRevs).length ? { expectedFieldRevs } : {}),
            ...(publication ? { publication } : {}),
        })
        if (requestRefs.current.get(formKey)?.id === entry.id) requestRefs.current.delete(formKey)
        if (result.conflict)
            return {
                saved: false,
                conflict: true,
                revision: result.revision,
                ...(result.conflicts ? { conflicts: result.conflicts } : {}),
            }
        if (!result.queued || !result.jobId) throw new Error("Change not queued")
        return { queued: true, jobId: result.jobId, revision: result.revision }
    }
    const [resumeError, setResumeError] = useState(""),
        [resumingId, setResumingId] = useState(""),
        [pendingWithdrawalJobId, setPendingWithdrawalJobId] = useState<string | null>(null)
    const resumingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const withdrawalObserved = Boolean(pendingWithdrawalJobId && jobs.some((job) => job.id === pendingWithdrawalJobId))
    useEffect(() => {
        if (withdrawalObserved) setPendingWithdrawalJobId(null)
    }, [withdrawalObserved])
    useEffect(() => {
        if (!pendingWithdrawalJobId) return
        const timer = setTimeout(() => {
            if (mountedRef.current) setPendingWithdrawalJobId(null)
        }, WITHDRAWAL_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [pendingWithdrawalJobId])
    const pendingWithdrawalLatch = Boolean(pendingWithdrawalJobId && !withdrawalObserved)
    const pending = jobs.some((job) => job.state === "queued" || job.state === "configured") || pendingWithdrawalLatch
    const sectionPanelNames = new Set(
        livePanels
            .filter((panel) => panel.kind === (section === "reaction" ? "reaction" : "verification"))
            .map((panel) => panel.name),
    )
    const sectionWithdrawals = (remote.roles.withdrawals ?? []).filter((row) =>
        section === "autorole"
            ? row.scope === "autorole"
            : row.scope === "panel" && (!row.panelName || sectionPanelNames.has(row.panelName)),
    )
    const resumeWithdrawal = async (withdrawal: NonNullable<DashboardRolesView["roles"]["withdrawals"]>[number]) => {
        if (!connected || pending || resumingRef.current) return
        resumingRef.current = true
        setResumeError("")
        setResumingId(withdrawal.withdrawalId)
        const operation: DashboardRoleOperation =
            withdrawal.scope === "autorole"
                ? { type: "autorole-retire" }
                : withdrawal.deletePanel
                  ? { type: "panel-delete", name: withdrawal.panelName ?? "" }
                  : { type: "panel-retire", name: withdrawal.panelName ?? "" }
        try {
            const result = await queue(`withdrawal:${withdrawal.withdrawalId}`, operation, revision)
            if (!mountedRef.current) return
            if ("conflict" in result && result.conflict) {
                setResumeError("Role settings changed elsewhere. Review the current state, then try again")
            } else if ("queued" in result && result.queued && result.jobId) {
                setPendingWithdrawalJobId(result.jobId)
            }
        } catch (cause) {
            if (mountedRef.current) setResumeError(requestError(cause, "Could not continue. Try again"))
        } finally {
            resumingRef.current = false
            if (mountedRef.current) setResumingId("")
        }
    }
    /** How many roles the running removal of a panel or of autorole took care of */
    const doneSoFar = (row: { scope: "panel" | "autorole"; panelName?: string }) => {
        const running = jobs.find(
            (job) =>
                job.state === "configured" &&
                job.done &&
                (row.scope === "autorole" ? job.section === "autorole" : job.subject?.item === row.panelName),
        )
        return running ? `, ${running.done} so far` : ""
    }
    const withdrawnFrom = (name: string | undefined) => {
        const panel = livePanels.find((row) => row.name === name)
        return panel ? titleOf(panel) : (name ?? "a deleted message")
    }
    const common = { connected, fresh, jobs, resetAfterApplied: true }
    /** A form of the section's own settings. Each form saves only what was changed in it */
    const settingsForm = (
        title: string,
        values: FormValues,
        rest: Partial<Parameters<typeof SettingsForm>[0]> & Pick<Parameters<typeof SettingsForm>[0], "fields">,
    ) => (
        <SettingsForm
            description=""
            {...common}
            {...rest}
            title={title}
            snapshot={{ revision, values, ...(remote.roles.fieldMeta ? { fieldMeta: remote.roles.fieldMeta } : {}) }}
            save={(draft, expectedRevision, meta) => {
                const { patch, expectedBase } = settingsPatch(draft, section, meta)
                if (patch.turnstileEnabled && turnstile !== "ready")
                    throw new FormInputError("Cloudflare is not set up completely by the bot's host")
                const picked: Record<string, number> = {}
                for (const [key, { setting }] of Object.entries(roleFields[section])) {
                    const rev = meta.baseFieldRevs[key] ?? meta.baseFieldRevs[setting]
                    if (setting in expectedBase && rev !== undefined && remote.roles.fieldMeta?.[setting] !== undefined)
                        picked[setting] = rev
                }
                return queue(
                    `settings:${title}`,
                    { type: "settings", patch },
                    expectedRevision,
                    undefined,
                    expectedBase,
                    Object.keys(picked).length ? picked : undefined,
                )
            }}
        />
    )
    const power = (title: string, enabled: boolean) =>
        settingsForm(title, { enabled }, { power: true, fields: () => null })
    const dangerForm = (
        title: string,
        submitLabel: string,
        confirmText: string,
        operation: DashboardRoleOperation,
        rest: { row?: string; context?: unknown; connected?: boolean } = {},
    ) => (
        <SettingsForm
            {...common}
            {...(rest.row ? { row: rest.row } : {})}
            connected={rest.connected ?? connected}
            title={title}
            description=""
            submitLabel={submitLabel}
            snapshot={{
                revision,
                values: { confirm: false },
                ...(rest.context !== undefined ? { context: rest.context } : {}),
            }}
            save={(draft, expectedRevision) => {
                if (!draft.confirm) throw new FormInputError(`Confirm first: ${confirmText}`)
                return queue(title, operation, expectedRevision)
            }}
            fields={(draft, edit, disabled) => (
                <label className="confirm-check">
                    <input
                        type="checkbox"
                        checked={Boolean(draft.confirm)}
                        disabled={disabled}
                        onChange={(event) => edit("confirm", event.target.checked)}
                    />
                    {confirmText}
                </label>
            )}
        />
    )
    const catalogProps = {
        catalog: props.catalog,
        catalogLoading: props.catalogLoading,
        catalogError: props.catalogError,
    }
    const panelForm = (kind: PanelKind, panel: RolesPanel) => (
        <SettingsForm
            {...common}
            row={panelRow(panel)}
            title={kind === "verification" ? "The message people react to" : titleOf(panel)}
            description=""
            draftKey="panel"
            fieldLabels={{
                mappings: "Reactions",
                enabled: "Reactions give roles",
                exclusive: "Only one role",
                publish: "New message",
                message: "New message",
                channelId: "Channel",
                content: "Message",
            }}
            fieldWords={panelWords}
            snapshot={{
                revision,
                values: panelValues(kind, panel),
                context: {
                    panelRevision: panel.revision,
                    withdrawing: panel.withdrawing,
                    published: panel.published
                        ? {
                              revision: panel.published.revision,
                              channelId: panel.published.channelId,
                              messageId: panel.published.messageId,
                          }
                        : null,
                },
            }}
            connected={connected && !panel.withdrawing && !missingNames.has(panel.name)}
            save={(draft, expectedRevision, meta) => {
                const { patch, expectedBase } = panelPatch(draft, panel, kind, meta),
                    inPlace = postedInPlace(panel) && draft.message !== "new"
                if (inPlace && patch.exclusive === true && !panel.exclusive)
                    throw new FormInputError("Allowing only one role needs a new message")
                if (inPlace && kind === "verification" && patch.mappings)
                    throw new FormInputError("Another emoji or role needs a new message")
                return queue(
                    `panel:${panel.name}`,
                    {
                        type: "panel-update",
                        name: panel.name,
                        expectedRevision: panel.revision,
                        patch,
                        ...(inPlace ? { inPlace: true as const } : {}),
                    },
                    expectedRevision,
                    panelPublication(draft, meta.baseValues, panel),
                    expectedBase,
                )
            }}
            fields={(draft, edit, disabled) => (
                <PanelFields
                    values={draft}
                    edit={edit}
                    disabled={disabled || panel.withdrawing}
                    kind={kind}
                    panel={panel}
                    {...catalogProps}
                />
            )}
        />
    )
    const endPanel = (kind: PanelKind, panel: RolesPanel) =>
        !missingNames.has(panel.name) && (
            <details>
                <summary>{kind === "verification" ? "Start over" : "Take the roles back or delete"}</summary>
                <div className="role-section own-heads">
                    {dangerForm(
                        `Take back roles: ${titleOf(panel)}`,
                        "Take back the roles",
                        "Take these roles from everyone and stop the message",
                        { type: "panel-retire", name: panel.name },
                        { row: panelRow(panel), context: panel.revision },
                    )}
                    {dangerForm(
                        `Delete: ${titleOf(panel)}`,
                        "Delete",
                        "Take these roles from everyone and delete it",
                        { type: "panel-delete", name: panel.name },
                        { row: panelRow(panel), context: panel.revision },
                    )}
                </div>
            </details>
        )
    const createPanel = (kind: PanelKind, title: string) => (
        <SettingsForm
            {...common}
            title={title}
            description=""
            snapshot={{
                revision,
                values: panelValues(
                    kind,
                    undefined,
                    props.catalog,
                    plainName(
                        freeName(
                            usualName(kind),
                            livePanels.map((panel) => panel.name),
                        ),
                    ),
                ),
            }}
            submitLabel={postNew ? "Create and post" : "Create without posting"}
            save={(draft, expectedRevision, meta) => {
                const title = String(draft.name).trim(),
                    taken = livePanels.map((panel) => panel.name)
                if (!title) throw new FormInputError("Give it a name")
                if (livePanels.some((panel) => titleOf(panel).toLowerCase() === title.toLowerCase()))
                    throw new FormInputError(`There is already one named ${title}. Choose another name`)
                // Commands need a name of their own, which a title in another script cannot give
                const name = freeName(nameFrom(title) || usualName(kind), taken)
                return queue(
                    "panel-create",
                    {
                        type: "panel-create",
                        name,
                        ...(kind === "reaction" ? { title } : {}),
                        kind,
                        mappings: parseMappings(String(draft.mappings), kind),
                        exclusive: Boolean(draft.exclusive),
                    },
                    expectedRevision,
                    panelPublication(draft, meta.baseValues),
                )
            }}
            fields={(draft, edit, disabled) => (
                <PanelFields
                    onPostChange={setPostNew}
                    values={draft}
                    edit={edit}
                    disabled={disabled}
                    kind={kind}
                    {...catalogProps}
                />
            )}
        />
    )
    const removed = missing.filter((panel) => panel.kind === (section === "reaction" ? "reaction" : "verification")),
        ownPanels = panels.filter((panel) => panel.kind === (section === "reaction" ? "reaction" : "verification"))

    return (
        <div className={section === "reaction" ? "role-section" : "role-section own-heads"}>
            {sectionWithdrawals.length > 0 && (
                <section className="notice" role="status" aria-label="Roles being taken back">
                    <ul className="request-list">
                        {sectionWithdrawals.map((row) => (
                            <li key={row.withdrawalId} className="list-action-row">
                                <span>
                                    {row.scope === "autorole"
                                        ? "Roles given on joining"
                                        : `Roles from ${withdrawnFrom(row.panelName)}`}
                                    {row.status === "blocked"
                                        ? " were not all taken back, because it stopped"
                                        : ` are being taken back${doneSoFar(row)}`}
                                </span>
                                <button
                                    type="button"
                                    className="secondary"
                                    disabled={!connected || pending || Boolean(resumingId)}
                                    onClick={() => void resumeWithdrawal(row)}
                                >
                                    Continue
                                </button>
                            </li>
                        ))}
                    </ul>
                    {resumeError && (
                        <p className="notice error" role="alert">
                            {resumeError}
                        </p>
                    )}
                </section>
            )}
            {removed.length > 0 && (
                <div className="notice" role="alert">
                    <p>This was deleted elsewhere. Your unsaved changes stay below to copy, but cannot be saved</p>
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            if (scope) for (const panel of removed) clearRowDrafts(scope, panelRow(panel))
                            setRemembered({ source: livePanels, drafts, panels: livePanels })
                        }}
                    >
                        Dismiss
                    </button>
                </div>
            )}
            {section === "reaction" && (
                <>
                    {power("Reaction roles", settings.panelsEnabled)}
                    {ownPanels.length > 0 ? (
                        <Items label="Messages with reaction roles">
                            {ownPanels.map((panel) => (
                                <Item
                                    key={panel.name}
                                    row={panelRow(panel)}
                                    name={
                                        <span className="panel-name">
                                            {titleOf(panel)}
                                            <span>{panel.mappings.map((mapping) => mapping.emoji).join(" ")}</span>
                                        </span>
                                    }
                                    state={panelState(panel, settings.panelsEnabled)}
                                >
                                    {() => (
                                        <>
                                            {panel.withdrawing && (
                                                <p className="notice" role="status">
                                                    Its roles are being taken back. Changes wait until that is done
                                                </p>
                                            )}
                                            <div className="own-heads">{panelForm("reaction", panel)}</div>
                                            {endPanel("reaction", panel)}
                                        </>
                                    )}
                                </Item>
                            ))}
                        </Items>
                    ) : null}
                    {livePanels.filter((panel) => panel.kind === "reaction").length < PANELS ? (
                        <Adder
                            label="New message with roles"
                            made={ownPanels.length}
                            open={!ownPanels.length}
                            draftKey="Create a reaction panel"
                        >
                            {createPanel("reaction", "Create a reaction panel")}
                        </Adder>
                    ) : (
                        <p className="field-help">{`${PANELS} messages is the most a server can have. Delete one to make another`}</p>
                    )}
                </>
            )}
            {section === "autorole" && (
                <>
                    {power("Roles on joining", settings.autoroleEnabled)}
                    <JoinForm {...{ settings, verification, catalogProps, settingsForm }} />
                    <details>
                        <summary>Take these roles back from everyone</summary>
                        {settings.autoroleIds.length || settings.reservations?.length ? (
                            <p className="field-help">Take every role off the lists above first</p>
                        ) : (
                            <div className="own-heads">
                                {dangerForm(
                                    "Take back joining roles",
                                    "Take back the roles",
                                    "Take these roles from everyone",
                                    { type: "autorole-retire" },
                                )}
                            </div>
                        )}
                    </details>
                </>
            )}
            {section === "verification" && (
                <>
                    {power("Verification", settings.verificationEnabled)}
                    {ownPanels.map((panel) => (
                        <StillToDo
                            key={panel.name}
                            panel={panel}
                            settings={settings}
                            catalog={props.catalog}
                            turnstile={turnstile}
                        />
                    ))}
                    {settings.verificationEnabled &&
                        verification?.enabled &&
                        verification.published &&
                        !verification.withdrawing && (
                            <VerificationMembers
                                client={client}
                                sessionToken={sessionToken}
                                serverId={remote.serverId}
                                connected={connected}
                            />
                        )}
                    {ownPanels.map((panel) => (
                        <div className="role-section own-heads" key={panel.name}>
                            {panel.withdrawing && (
                                <p className="notice" role="status">
                                    The access role is being taken back. Changes wait until that is done
                                </p>
                            )}
                            {panelForm("verification", panel)}
                            {endPanel("verification", panel)}
                        </div>
                    ))}
                    {!livePanels.some((panel) => panel.kind === "verification") &&
                        createPanel("verification", "Create a verification panel")}
                    {turnstile === "off" ? (
                        <CloudflareChoice missing />
                    ) : (
                        settingsForm(
                            "Web check",
                            { turnstile: settings.turnstileEnabled ?? false },
                            {
                                fieldLabels: { turnstile: "Ask Cloudflare too" },
                                fields: (draft, edit, disabled) => (
                                    <CloudflareChoice
                                        checked={Boolean(draft.turnstile)}
                                        // One that cannot work can still be turned off
                                        disabled={disabled || (turnstile === "broken" && !draft.turnstile)}
                                        onChange={(value) => edit("turnstile", value)}
                                    />
                                ),
                            },
                        )
                    )}
                    {settingsForm(
                        "Time to verify",
                        {
                            kick: settings.verificationKickEnabled ?? false,
                            hours: String(settings.verificationKickHours ?? VERIFICATION_KICK_HOURS),
                        },
                        {
                            fieldLabels: { kick: "Kick who does not verify", hours: "Hours to verify" },
                            fields: (draft, edit, disabled) => (
                                <KickChoice
                                    checked={Boolean(draft.kick)}
                                    hours={String(draft.hours)}
                                    disabled={disabled}
                                    onCheck={(value) => edit("kick", value)}
                                    onHours={(value) => edit("hours", value)}
                                />
                            ),
                        },
                    )}
                    <NewcomerMessages settings={settings} replyStyle={props.replyStyle} />
                </>
            )}
            <RequestNotices
                jobs={jobs.filter((job) => job.section === section && !("background" in job && job.background))}
            />
        </div>
    )
}
/** The draft row of a panel's forms, which also keeps a deleted panel in view while one of them holds unsaved changes */
const panelRow = (panel: RolesPanel) => `panel:${panel.name}`
const panelState = (panel: RolesPanel, featureOn: boolean): DashboardOverviewState =>
    !panel.enabled || !featureOn
        ? "off"
        : panel.withdrawing || panel.published?.revision !== panel.revision
          ? "setup"
          : "on"
/** The name a new panel starts from. Names are shared by both kinds */
const usualName = (kind: PanelKind) => (kind === "verification" ? "rules" : "roles")

/** What still keeps newcomers from getting in */
function StillToDo({
    turnstile,
    panel,
    settings,
    catalog,
}: {
    turnstile: "off" | "ready" | "broken"
    panel: RolesPanel
    settings: RolesSettings
    catalog: DashboardCatalog | undefined
}) {
    const mapping = panel.mappings[0],
        published = panel.published
    const channel = catalog?.channels.find((item) => item.id === published?.channelId),
        role = catalog?.roles.find((item) => item.id === mapping?.roleId)
    const problems = [
        !settings.verificationEnabled && "Verification is off, so newcomers get no roles",
        settings.turnstileEnabled &&
            turnstile === "broken" &&
            "Cloudflare is not set up completely by the bot's host. Turn it off or ask them",
        !mapping && "Choose an emoji and a role",
        panel.withdrawing ? "The access role is still being taken back" : !panel.enabled && "The message is turned off",
        !published ? "Post the message" : published.revision !== panel.revision && "Post the changed message again",
        catalog && published && !channel && "The channel of the message is gone. Post it somewhere else",
        catalog && mapping && !role && "The access role is gone. Choose another one",
    ].filter(Boolean)
    if (!problems.length) return null
    return (
        <ul className="entry-problems" aria-label="Still to do">
            {problems.map((problem) => (
                <li key={String(problem)}>{problem}</li>
            ))}
        </ul>
    )
}
/** Everyone passes the web check. Cloudflare on top is recommended, and `missing` where the bot's host has no keys for it */
function CloudflareChoice({
    checked = false,
    disabled = false,
    missing = false,
    onChange,
}: {
    checked?: boolean
    disabled?: boolean
    missing?: boolean
    onChange?: (checked: boolean) => void
}) {
    return (
        <fieldset className="entry-choice">
            <legend>Web check</legend>
            <label>
                <input
                    type="checkbox"
                    aria-label="Ask Cloudflare too"
                    checked={checked}
                    disabled={disabled || missing}
                    onChange={(event) => onChange?.(event.target.checked)}
                />
                <span>
                    Ask Cloudflare too
                    <small>
                        Recommended. It also spots programs that steer a browser
                        {missing && (
                            <>
                                {". "}
                                <a
                                    href="https://neonflux.neontechspace.com/docs/self-hosting/optional-services/#turnstile-for-verification"
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    The bot&apos;s host sets it up once
                                </a>
                            </>
                        )}
                    </small>
                </span>
            </label>
        </fieldset>
    )
}

/** The direct messages a newcomer gets: The link after the reaction and, where that is on, the goodbye once the time is up */
function NewcomerMessages({
    settings,
    replyStyle,
}: {
    settings: RolesSettings
    replyStyle: "embed" | "text" | undefined
}) {
    const server = useServerName(),
        kick = useDrafted<boolean>("Time to verify", "kick", settings.verificationKickEnabled ?? false),
        hours = useDrafted<string>(
            "Time to verify",
            "hours",
            String(settings.verificationKickHours ?? VERIFICATION_KICK_HOURS),
        )
    return (
        <section className="newcomer-messages" aria-labelledby="newcomer-messages">
            <h2 id="newcomer-messages">What newcomers get by direct message</h2>
            <DirectMessage
                heading="After the reaction"
                look={{ replyStyle }}
                card={verificationLinkCard(server, `${window.location.origin}/verify`, "a1b2c3")}
            />
            {kick && (
                <DirectMessage
                    heading="When the time is up"
                    look={{ replyStyle }}
                    card={notVerifiedCard(server, Number(hours) || 1)}
                />
            )}
        </section>
    )
}

/** Whether newcomers who never verify are kicked, and how long they have. The hours show only while it is on */
function KickChoice({
    checked,
    hours,
    disabled,
    onCheck,
    onHours,
}: {
    checked: boolean
    hours: string
    disabled: boolean
    onCheck: (checked: boolean) => void
    onHours: (hours: string) => void
}) {
    return (
        <fieldset className="entry-choice">
            <legend>Time to verify</legend>
            <label>
                <input
                    type="checkbox"
                    aria-label="Kick who does not verify"
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) => onCheck(event.target.checked)}
                />
                <span>
                    Kick who does not verify
                    <small>
                        For everyone who joins from now on. A direct message tells them why, and they can join again
                    </small>
                </span>
            </label>
            {checked && (
                <NumberField
                    label="Hours to verify"
                    value={hours}
                    onChange={onHours}
                    disabled={disabled}
                    min={1}
                    max={VERIFICATION_KICK_HOURS_MAX}
                />
            )}
        </fieldset>
    )
}

/** The roles newcomers get, and people who get roles of their own */
function JoinForm({
    settings,
    verification,
    catalogProps,
    settingsForm,
}: {
    settings: RolesSettings
    verification: RolesPanel | undefined
    catalogProps: {
        catalog: DashboardCatalog | undefined
        catalogLoading: boolean | undefined
        catalogError: boolean | undefined
    }
    settingsForm: (
        title: string,
        values: FormValues,
        rest: Partial<Parameters<typeof SettingsForm>[0]> & Pick<Parameters<typeof SettingsForm>[0], "fields">,
    ) => ReactNode
}) {
    const { catalog, catalogLoading, catalogError } = catalogProps
    const gated = Boolean(verification && (verification.published || verification.mappings.length > 0)),
        broken =
            gated &&
            (!settings.verificationEnabled ||
                !verification!.enabled ||
                verification!.withdrawing ||
                verification!.published?.revision !== verification!.revision)
    return settingsForm(
        "Newcomers get",
        {
            humansOnly: settings.humansOnly,
            roleIds: JSON.stringify(settings.autoroleIds),
            reservations: JSON.stringify(settings.reservations ?? []),
        },
        {
            fieldLabels: { humansOnly: "Skip bots", roleIds: "Roles", reservations: "Reserved people" },
            fieldWords: {
                reservations: (value, name) =>
                    (JSON.parse(value) as RoleReservation[])
                        .map((row) => `${row.userId}: ${row.roleIds.map(name).join(", ")}`)
                        .join(". ") || "Nobody",
            },
            fields: (draft, edit, disabled) => (
                <>
                    <SearchPicker
                        catalog
                        label={gated ? "Roles once verified" : "Roles for new members"}
                        options={selectableRoles(catalog)}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        multiple
                        value={JSON.parse(String(draft.roleIds)) as string[]}
                        disabled={disabled}
                        onChange={(ids) => edit("roleIds", JSON.stringify(ids))}
                    />
                    {broken && (
                        <p className="notice" role="status">
                            Nobody can get through verification right now, so newcomers get no roles
                        </p>
                    )}
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(draft.humansOnly)}
                            disabled={disabled}
                            onChange={(event) => edit("humansOnly", event.target.checked)}
                        />
                        Skip bots
                    </label>
                    <Fold summary="Extra roles when certain people join" open={Boolean(settings.reservations?.length)}>
                        <ReservationFields values={draft} edit={edit} disabled={disabled} {...catalogProps} />
                    </Fold>
                </>
            ),
        },
    )
}
function ReservationFields({
    values,
    edit,
    disabled,
    catalog,
    catalogLoading,
    catalogError,
}: {
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
}) {
    const reservations = JSON.parse(String(values.reservations)) as RoleReservation[]
    const { keys, addKey, removeKey } = useRowKeys(reservations.length)
    const change = (rows: RoleReservation[]) => edit("reservations", JSON.stringify(rows))
    const patch = (index: number, row: Partial<RoleReservation>) =>
        change(reservations.map((reservation, i) => (i === index ? { ...reservation, ...row } : reservation)))
    return (
        <div className="reservations">
            {reservations.map((reservation, index) => (
                <fieldset className="reservation" key={keys[index]}>
                    <legend className="visually-hidden">Person {index + 1}</legend>
                    <MemberField
                        required
                        value={reservation.userId}
                        disabled={disabled}
                        onChange={(userId) => patch(index, { userId })}
                    />
                    <SearchPicker
                        catalog
                        label={`Roles for person ${index + 1}`}
                        options={selectableRoles(catalog)}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        multiple
                        disabled={disabled}
                        value={reservation.roleIds}
                        onChange={(roleIds) => patch(index, { roleIds })}
                    />
                    <button
                        type="button"
                        className="quiet"
                        disabled={disabled}
                        aria-label={`Remove person ${index + 1}`}
                        onClick={() => {
                            removeKey(index)
                            change(reservations.filter((_, i) => i !== index))
                        }}
                    >
                        Remove
                    </button>
                </fieldset>
            ))}
            <button
                type="button"
                className="secondary"
                disabled={disabled || reservations.length >= ROLES_RESERVATIONS}
                onClick={() => {
                    addKey()
                    change([...reservations, { userId: "", roleIds: [] }])
                }}
            >
                Add a person
            </button>
            {reservations.length >= ROLES_RESERVATIONS && (
                <p className="field-help">{`${ROLES_RESERVATIONS} people is the most a server can have here`}</p>
            )}
        </div>
    )
}
