import { isId, isName } from "@neonflux/contracts/common"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    ROLES_AUTOROLES,
    ROLES_MAPPING_SCOPE,
    ROLES_RESERVATIONS,
    type RolesMapping,
    type RolesPanel,
    type RolesSettings,
} from "@neonflux/contracts/roles"
import type {
    DashboardCatalog,
    DashboardRolesView,
    DashboardRoleOperation,
} from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import { clearDraft, readDraft, useDraftScope, useDraftVersion } from "./drafts"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { JobStatus } from "./job-status"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormSaveResult, FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { MessageBuilder } from "./message-builder"
import { validateMessage } from "./message-content"
import { DisclosureCollapse } from "./neonflux-art"
import { SectionSkeleton } from "./section-skeleton"
import { publicationChannels, selectableRoles } from "./catalog-options"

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
}
/** Reaction roles, autorole and verification share one live view of the server's role settings */
export function RolesSection(props: SectionProps & { section: RoleSection }) {
    const { client, sessionToken, serverId } = props,
        { data: remote, error, fresh } = useLiveQuery(client, dashboardApi.roles, { sessionToken, serverId })
    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    Live role settings are unavailable. Refresh your sign-in or check your server permission. Your draft
                    has been kept
                </p>
            )}
            {remote ? (
                <RoleSettings
                    section={props.section}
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
                !error && <SectionSkeleton variant="form" label="Loading role settings…" />
            )}
        </>
    )
}
function parseIds(text: string, max = 20): string[] {
    const ids = JSON.parse(text) as unknown
    if (!Array.isArray(ids) || ids.length > max || ids.some((id) => !isId(id)) || new Set(ids).size !== ids.length)
        throw new FormInputError(`Choose up to ${max} distinct roles`)
    return ids as string[]
}
function parseMappings(text: string, section: RoleSection): RolesMapping[] {
    const rows = JSON.parse(text) as RolesMapping[]
    if (rows.length < 1 || rows.length > (section === "verification" ? 1 : 20))
        throw new FormInputError(
            section === "verification"
                ? "Verification needs exactly one access role mapping"
                : "Choose one to twenty role mappings",
        )
    for (const row of rows) {
        if (!row.emoji.trim() || !isId(row.roleId)) throw new FormInputError("Each mapping needs an emoji and a role")
        parseIds(JSON.stringify(row.prerequisiteRoleIds), ROLES_MAPPING_SCOPE)
        parseIds(JSON.stringify(row.exclusionRoleIds), ROLES_MAPPING_SCOPE)
    }
    if (new Set(rows.map((row) => row.emoji)).size !== rows.length)
        throw new FormInputError("Each emoji can appear once on a panel")
    if (new Set(rows.map((row) => row.roleId)).size !== rows.length)
        throw new FormInputError("Each role can come from one emoji on a panel")
    return rows
}
type RoleReservation = NonNullable<RolesSettings["reservations"]>[number]
function parseReservations(text: string): RoleReservation[] {
    const rows = JSON.parse(text) as RoleReservation[]
    if (rows.length > ROLES_RESERVATIONS)
        throw new FormInputError(`Reserve roles for up to ${ROLES_RESERVATIONS} users`)
    const users = new Set<string>()
    return rows.map((row) => {
        const userId = row.userId.trim()
        if (!isId(userId)) throw new FormInputError("Each reservation needs a valid user ID")
        if (users.has(userId)) throw new FormInputError("Each user can have only one role reservation")
        users.add(userId)
        const roleIds = parseIds(JSON.stringify(row.roleIds))
        if (!roleIds.length) throw new FormInputError("Choose at least one role for each reserved user")
        return { userId, roleIds }
    })
}
function parseSectionSettings(values: FormValues, section: RoleSection) {
    return section === "reaction"
        ? { panelsEnabled: Boolean(values.enabled) }
        : section === "autorole"
          ? {
                autoroleEnabled: Boolean(values.enabled),
                humansOnly: Boolean(values.humansOnly),
                autoroleIds: parseIds(String(values.roleIds), ROLES_AUTOROLES),
                reservations: parseReservations(String(values.reservations)),
            }
          : { verificationEnabled: Boolean(values.enabled), advancedVerificationEnabled: Boolean(values.advanced) }
}
const roleFieldMap: Record<RoleSection, Record<string, string>> = {
    reaction: { enabled: "panelsEnabled" },
    autorole: {
        enabled: "autoroleEnabled",
        humansOnly: "humansOnly",
        roleIds: "autoroleIds",
        reservations: "reservations",
    },
    verification: { enabled: "verificationEnabled", advanced: "advancedVerificationEnabled" },
}
function settingsPatch(
    draft: FormValues,
    section: RoleSection,
    meta: FormSaveMeta,
): {
    patch: Extract<DashboardRoleOperation, { type: "settings" }>["patch"]
    expectedBase: Record<string, unknown>
} {
    const proposed = parseSectionSettings(draft, section)
    const base = parseSectionSettings(meta.baseValues, section)
    const allowed = new Set(
        [...meta.dirtyKeys].map((key) => roleFieldMap[section][key]).filter((key): key is string => Boolean(key)),
    )
    if (
        "autoroleIds" in proposed &&
        new Set([
            ...(proposed.autoroleIds ?? []),
            ...(proposed.reservations ?? []).flatMap((reservation) => reservation.roleIds),
        ]).size > 1000
    )
        throw new FormInputError("Choose up to one thousand distinct roles across defaults and reservations")
    const entries = Object.entries(proposed).filter(
        ([key, value]) =>
            allowed.has(key) && JSON.stringify(value) !== JSON.stringify((base as Record<string, unknown>)[key]),
    )
    if (!entries.length) throw new FormInputError("These values match the current settings")
    const patch = Object.fromEntries(entries) as Extract<DashboardRoleOperation, { type: "settings" }>["patch"]
    const expectedBase = Object.fromEntries(entries.map(([key]) => [key, (base as Record<string, unknown>)[key]]))
    return { patch, expectedBase }
}
const newMapping = (): RolesMapping => ({ emoji: "✅", roleId: "", prerequisiteRoleIds: [], exclusionRoleIds: [] })
/** A reaction panel posted at its current revision changes under its posted message */
const postedInPlace = (panel: RolesPanel) => panel.kind === "reaction" && panel.published?.revision === panel.revision
function panelValues(panel?: RolesPanel): FormValues {
    return {
        name: panel?.name ?? "",
        mappings: JSON.stringify(panel?.mappings ?? [newMapping()]),
        enabled: panel?.enabled ?? true,
        exclusive: panel?.exclusive ?? false,
        publish: false,
        message: "keep",
        channelId: "",
        content: JSON.stringify(panel?.published?.content ?? { content: "" }),
    }
}
function panelPatch(draft: FormValues, panel: RolesPanel, section: RoleSection, meta: FormSaveMeta) {
    const mappings = parseMappings(String(draft.mappings), section)
    const baseMappings = JSON.parse(String(meta.baseValues.mappings)) as RolesMapping[]
    const patch: { enabled?: boolean; exclusive?: boolean; mappings?: RolesMapping[] } = {}
    const expectedBase: Record<string, unknown> = {}
    if (meta.dirtyKeys.has("enabled") && Boolean(draft.enabled) !== Boolean(meta.baseValues.enabled)) {
        patch.enabled = Boolean(draft.enabled)
        expectedBase.enabled = Boolean(meta.baseValues.enabled)
    }
    if (meta.dirtyKeys.has("exclusive") && Boolean(draft.exclusive) !== Boolean(meta.baseValues.exclusive)) {
        patch.exclusive = Boolean(draft.exclusive)
        expectedBase.exclusive = Boolean(meta.baseValues.exclusive)
    }
    if (meta.dirtyKeys.has("mappings") && JSON.stringify(mappings) !== JSON.stringify(baseMappings)) {
        patch.mappings = mappings
        expectedBase.mappings = baseMappings
    }
    if (!Object.keys(patch).length) {
        patch.enabled = panel.enabled
        expectedBase.enabled = Boolean(meta.baseValues.enabled)
    }
    return { patch, expectedBase }
}

const WITHDRAWAL_SAFETY_MS = 10_000

function useRowKeys(length: number) {
    const nextIdRef = useRef(0)
    const keysRef = useRef<string[]>([])
    const mint = () => `row-${++nextIdRef.current}`
    while (keysRef.current.length < length) keysRef.current.push(mint())
    if (keysRef.current.length > length) keysRef.current = keysRef.current.slice(0, length)
    const addKey = () => {
        keysRef.current = [...keysRef.current, mint()]
    }
    const removeKey = (index: number) => {
        keysRef.current = keysRef.current.filter((_, i) => i !== index)
    }
    return { keys: keysRef.current, addKey, removeKey }
}

export function RoleSettings(props: Props) {
    const { section, remote, sessionToken, client, connected, fresh = true } = props
    const scope = useDraftScope(),
        drafts = useDraftVersion()
    const requestRefs = useRef(new Map<string, { key: string; id: string }>())
    const { settings, panels: livePanels, revision, jobs } = remote.roles
    const missingTurnstile = [
        !props.turnstileSiteConfigured && "the dashboard site key",
        !remote.roles.turnstileBackendReady && "the Convex secret and dashboard hostname",
    ]
        .filter(Boolean)
        .join(" and ")
    const [remembered, setRemembered] = useState({ source: livePanels, drafts, panels: livePanels })
    const currentNames = new Set(livePanels.map((panel) => panel.name))
    // A panel removed elsewhere stays while its form holds an unsaved draft, and goes when the draft ends
    const missing = remembered.panels.filter(
        (panel) =>
            !currentNames.has(panel.name) &&
            scope !== undefined &&
            readDraft(scope, `Panel: ${panel.name}`) !== undefined,
    )
    const panels = [...livePanels, ...missing]
    if (remembered.source !== livePanels || remembered.drafts !== drafts)
        setRemembered({ source: livePanels, drafts, panels })
    const missingNames = new Set(missing.map((panel) => panel.name))
    const [postNew, setPostNew] = useState(false)
    const verification = livePanels.find((panel) => panel.kind === "verification")
    const names = { reaction: "Reaction roles", autorole: "Autorole", verification: "Verification" }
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
    const pickerProps = {
        options: selectableRoles(props.catalog),
        loading: props.catalogLoading,
        allowManual: props.catalogError,
    }
    const values: FormValues = {
        ...(section === "reaction"
            ? { enabled: settings.panelsEnabled }
            : section === "autorole"
              ? {
                    enabled: settings.autoroleEnabled,
                    humansOnly: settings.humansOnly,
                    roleIds: JSON.stringify(settings.autoroleIds),
                    reservations: JSON.stringify(settings.reservations ?? []),
                }
              : { enabled: settings.verificationEnabled, advanced: settings.advancedVerificationEnabled ?? false }),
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
        } catch {
            if (mountedRef.current) setResumeError("Could not queue role removal. Try again")
        } finally {
            resumingRef.current = false
            if (mountedRef.current) setResumingId("")
        }
    }
    return (
        <div className="role-section">
            {sectionWithdrawals.length > 0 && (
                <section className="panel notice" role="status" aria-label="Open role withdrawals">
                    <h2>Role removal in progress</h2>
                    <ul className="request-list">
                        {sectionWithdrawals.map((row) => (
                            <li key={row.withdrawalId} className="list-action-row">
                                <span>
                                    {row.scope === "autorole"
                                        ? `Autorole revision ${row.revision}`
                                        : `Panel ${row.panelName ?? "unknown"} revision ${row.revision}${row.deletePanel ? " (deleting panel)" : ""}`}
                                    : {row.status === "blocked" ? "Blocked, needs retry" : "Pending"}
                                </span>
                                <button
                                    type="button"
                                    className="secondary"
                                    disabled={!connected || pending || Boolean(resumingId)}
                                    onClick={() => void resumeWithdrawal(row)}
                                >
                                    Continue removal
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
            {section === "verification" && (
                <VerificationRoute
                    missingTurnstile={missingTurnstile}
                    panel={verification}
                    settings={settings}
                    catalog={props.catalog}
                    prefix={remote.general.prefix}
                />
            )}
            <SettingsForm
                title={names[section]}
                description={
                    section === "reaction"
                        ? "Let members choose safe roles by reacting to published panels"
                        : section === "autorole"
                          ? "Assign default and reserved roles when members join or rejoin. Reservations stay configured until removed"
                          : "Use a reaction panel to grant an access role. Advanced mode adds a Turnstile check and a timed visual challenge"
                }
                snapshot={{
                    revision,
                    values,
                    ...(remote.roles.fieldMeta ? { fieldMeta: remote.roles.fieldMeta } : {}),
                }}
                connected={connected}
                fresh={fresh}
                jobs={jobs}
                resetAfterApplied
                submitLabel="Save changes"
                save={(draft, expectedRevision, meta) => {
                    const { patch, expectedBase } = settingsPatch(draft, section, meta)
                    if (patch.advancedVerificationEnabled && missingTurnstile)
                        throw new FormInputError("Check Turnstile configuration before enabling the challenge")
                    let expectedFieldRevs: Record<string, number> | undefined
                    if (remote.roles.fieldMeta) {
                        const picked: Record<string, number> = {}
                        for (const patchKey of Object.keys(expectedBase)) {
                            const formKey =
                                patchKey === "panelsEnabled" ||
                                patchKey === "autoroleEnabled" ||
                                patchKey === "verificationEnabled"
                                    ? "enabled"
                                    : patchKey === "autoroleIds"
                                      ? "roleIds"
                                      : patchKey === "advancedVerificationEnabled"
                                        ? "advanced"
                                        : patchKey
                            const rev = meta.baseFieldRevs[formKey] ?? meta.baseFieldRevs[patchKey]
                            if (rev !== undefined && remote.roles.fieldMeta[patchKey] !== undefined)
                                picked[patchKey] = rev
                        }
                        if (Object.keys(picked).length) expectedFieldRevs = picked
                    }
                    return queue(
                        "settings",
                        { type: "settings", patch },
                        expectedRevision,
                        undefined,
                        expectedBase,
                        expectedFieldRevs,
                    )
                }}
                fields={(draft, edit, disabled) => (
                    <>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(draft.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Enabled
                        </label>
                        {section === "autorole" && (
                            <>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(draft.humansOnly)}
                                        disabled={disabled}
                                        onChange={(event) => edit("humansOnly", event.target.checked)}
                                    />
                                    Human accounts only
                                </label>
                                <SearchPicker
                                    catalog
                                    label="Roles for new members"
                                    {...pickerProps}
                                    multiple
                                    value={JSON.parse(String(draft.roleIds)) as string[]}
                                    disabled={disabled}
                                    onChange={(ids) => edit("roleIds", JSON.stringify(ids))}
                                />
                                <p className="field-help">
                                    Up to {ROLES_AUTOROLES} default roles. The bot checks Fluxer permissions and role
                                    order before applying
                                </p>
                                <JoinPreview
                                    draft={draft}
                                    catalog={props.catalog}
                                    verification={verification}
                                    verificationEnabled={settings.verificationEnabled}
                                />
                                <ReservationFields
                                    values={draft}
                                    edit={edit}
                                    disabled={disabled}
                                    catalog={props.catalog}
                                    catalogLoading={props.catalogLoading}
                                    catalogError={props.catalogError}
                                />
                            </>
                        )}
                        {section === "autorole" && (
                            <p className="field-help">
                                Existing member roles stay as they are after a settings change. The{" "}
                                <code>{remote.general.prefix}autorole history</code> and{" "}
                                <code>{remote.general.prefix}autorole retire</code> commands stay available
                            </p>
                        )}
                        {section === "verification" && (
                            <>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(draft.advanced)}
                                        disabled={disabled || (!!missingTurnstile && !draft.advanced)}
                                        onChange={(event) => edit("advanced", event.target.checked)}
                                    />
                                    Advanced visual challenge
                                </label>
                                <p className="field-help">
                                    {draft.advanced
                                        ? "After a reaction, NeonFlux sends a direct message with a link to the web challenge. Members sign in with the same account"
                                        : "A reaction on the published panel requests the access role without a web challenge"}
                                </p>
                            </>
                        )}
                    </>
                )}
            />
            {section === "autorole" && (
                <details>
                    <summary>Retire autorole · Remove previously granted roles</summary>
                    <SettingsForm
                        title="Retire autorole"
                        description="Remove roles that NeonFlux previously granted through autorole. Clear default and reserved roles above first. Needs Owner or Administrator"
                        snapshot={{ revision, values: { confirm: false } }}
                        connected={
                            connected && settings.autoroleIds.length === 0 && (settings.reservations?.length ?? 0) === 0
                        }
                        fresh={fresh}
                        jobs={jobs}
                        resetAfterApplied
                        submitLabel="Retire autorole"
                        save={(draft, expectedRevision) => {
                            if (!draft.confirm) throw new FormInputError("Confirm retiring autorole")
                            return queue("autorole-retire", { type: "autorole-retire" }, expectedRevision)
                        }}
                        fields={(draft, edit, disabled) => (
                            <label>
                                <input
                                    type="checkbox"
                                    className="confirm-check"
                                    checked={Boolean(draft.confirm)}
                                    disabled={disabled}
                                    onChange={(event) => edit("confirm", event.target.checked)}
                                />
                                Confirm removing all roles granted by autorole
                            </label>
                        )}
                    />
                </details>
            )}
            {section !== "autorole" && (
                <>
                    {missing.some((panel) => panel.kind === (section === "reaction" ? "reaction" : "verification")) && (
                        <div className="notice" role="alert">
                            <p>
                                A panel was removed elsewhere. Its form and draft are kept below for copying, with saves
                                disabled
                            </p>
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => {
                                    if (scope) for (const panel of missing) clearDraft(scope, `Panel: ${panel.name}`)
                                    setRemembered({ source: livePanels, drafts, panels: livePanels })
                                }}
                            >
                                Dismiss removed panels and their drafts
                            </button>
                        </div>
                    )}
                    {panels
                        .filter((panel) => panel.kind === (section === "reaction" ? "reaction" : "verification"))
                        .map((panel) => (
                            <div className="role-section" key={panel.name}>
                                <SettingsForm
                                    title={`Panel: ${panel.name}`}
                                    description={
                                        panel.withdrawing
                                            ? "This panel is being withdrawn. Further changes wait for the withdrawal to finish"
                                            : panel.published
                                              ? `Published in ${props.catalog?.channels.find((channel) => channel.id === panel.published!.channelId)?.name ?? `channel ${panel.published.channelId}`}. ${postedInPlace(panel) ? "Changes apply to this message, and reactions whose role is unchanged stay" : "A change waits for a new panel message"}${panel.published.pendingClear?.length ? `. Reactions to update: ${panel.published.pendingClear.join(" ")}` : ""}`
                                              : "Configured but not yet published. Choose a channel and request publication to make this panel available"
                                    }
                                    snapshot={{
                                        revision,
                                        values: panelValues(panel),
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
                                    fresh={fresh}
                                    jobs={jobs}
                                    resetAfterApplied
                                    submitLabel="Save panel"
                                    save={(draft, expectedRevision, meta) => {
                                        const { patch, expectedBase } = panelPatch(draft, panel, section, meta),
                                            posted = postedInPlace(panel),
                                            choice = posted ? String(draft.message) : "new"
                                        if (posted && choice !== "new" && patch.exclusive === true && !panel.exclusive)
                                            throw new FormInputError(
                                                "Switching to one choice needs a new panel message",
                                            )
                                        return queue(
                                            `panel:${panel.name}`,
                                            {
                                                type: "panel-update",
                                                name: panel.name,
                                                expectedRevision: panel.revision,
                                                patch,
                                                ...(posted && choice !== "new" ? { inPlace: true as const } : {}),
                                            },
                                            expectedRevision,
                                            choice === "edit"
                                                ? {
                                                      channelId: panel.published!.channelId,
                                                      content: validateMessage(JSON.parse(String(draft.content))),
                                                      edit: true,
                                                  }
                                                : publication(
                                                      posted && choice === "new" ? { ...draft, publish: true } : draft,
                                                  ),
                                            expectedBase,
                                        )
                                    }}
                                    fields={(draft, edit, disabled) => (
                                        <PanelFields
                                            values={draft}
                                            edit={edit}
                                            disabled={disabled || panel.withdrawing}
                                            existing
                                            featureEnabled={
                                                section === "reaction"
                                                    ? settings.panelsEnabled
                                                    : settings.verificationEnabled
                                            }
                                            publishedChannel={panel.published?.channelId}
                                            {...(postedInPlace(panel)
                                                ? { posted: { exclusive: panel.exclusive } }
                                                : {})}
                                            section={section}
                                            catalog={props.catalog}
                                            catalogLoading={props.catalogLoading}
                                            catalogError={props.catalogError}
                                        />
                                    )}
                                />
                                {!missingNames.has(panel.name) && (
                                    <details>
                                        <summary>Retire or delete panel {panel.name}</summary>
                                        <div className="role-section">
                                            <SettingsForm
                                                title={`Retire roles: ${panel.name}`}
                                                description="Remove roles granted by this panel and unpublish it without deleting the panel configuration. Needs Owner or Administrator"
                                                snapshot={{
                                                    revision,
                                                    values: { confirm: false },
                                                    context: panel.revision,
                                                }}
                                                connected={connected}
                                                fresh={fresh}
                                                jobs={jobs}
                                                resetAfterApplied
                                                submitLabel="Retire roles"
                                                save={(draft, expectedRevision) => {
                                                    if (!draft.confirm)
                                                        throw new FormInputError(`Confirm retiring panel ${panel.name}`)
                                                    return queue(
                                                        `panel-retire:${panel.name}`,
                                                        { type: "panel-retire", name: panel.name },
                                                        expectedRevision,
                                                    )
                                                }}
                                                fields={(draft, edit, disabled) => (
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            className="confirm-check"
                                                            checked={Boolean(draft.confirm)}
                                                            disabled={disabled}
                                                            onChange={(event) => edit("confirm", event.target.checked)}
                                                        />
                                                        Confirm retiring roles from {panel.name}
                                                    </label>
                                                )}
                                            />
                                            <SettingsForm
                                                title={`Delete panel: ${panel.name}`}
                                                description="Remove all roles granted by this panel across every revision and delete the panel. Needs Owner or Administrator"
                                                snapshot={{
                                                    revision,
                                                    values: { confirm: false },
                                                    context: panel.revision,
                                                }}
                                                connected={connected}
                                                fresh={fresh}
                                                jobs={jobs}
                                                resetAfterApplied
                                                submitLabel="Delete panel"
                                                save={(draft, expectedRevision) => {
                                                    if (!draft.confirm)
                                                        throw new FormInputError(`Confirm deleting panel ${panel.name}`)
                                                    return queue(
                                                        `panel-delete:${panel.name}`,
                                                        { type: "panel-delete", name: panel.name },
                                                        expectedRevision,
                                                    )
                                                }}
                                                fields={(draft, edit, disabled) => (
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            className="confirm-check"
                                                            checked={Boolean(draft.confirm)}
                                                            disabled={disabled}
                                                            onChange={(event) => edit("confirm", event.target.checked)}
                                                        />
                                                        Confirm deleting panel {panel.name}
                                                    </label>
                                                )}
                                            />
                                        </div>
                                    </details>
                                )}
                            </div>
                        ))}
                    {(section === "reaction"
                        ? livePanels.filter((panel) => panel.kind === "reaction").length < 50
                        : !livePanels.some((panel) => panel.kind === "verification")) && (
                        <SettingsForm
                            title={section === "reaction" ? "Create a reaction panel" : "Create a verification panel"}
                            description="Set up the role mapping and optionally post the panel to a channel. Posting runs live Fluxer permission checks"
                            snapshot={{ revision, values: panelValues() }}
                            connected={connected}
                            fresh={fresh}
                            jobs={jobs}
                            resetAfterApplied
                            submitLabel={postNew ? "Create and post" : "Create draft panel"}
                            save={(draft, expectedRevision) => {
                                const name = String(draft.name).trim().toLowerCase()
                                if (!isName(name))
                                    throw new FormInputError(
                                        "Use a panel name with up to thirty-two lowercase letters, digits, underscores or hyphens",
                                    )
                                return queue(
                                    "panel-create",
                                    {
                                        type: "panel-create",
                                        name,
                                        kind: section === "reaction" ? "reaction" : "verification",
                                        mappings: parseMappings(String(draft.mappings), section),
                                        exclusive: Boolean(draft.exclusive),
                                    },
                                    expectedRevision,
                                    publication(draft),
                                )
                            }}
                            fields={(draft, edit, disabled) => (
                                <PanelFields
                                    onPostChange={setPostNew}
                                    featureEnabled={
                                        section === "reaction" ? settings.panelsEnabled : settings.verificationEnabled
                                    }
                                    values={draft}
                                    edit={edit}
                                    disabled={disabled}
                                    section={section}
                                    catalog={props.catalog}
                                    catalogLoading={props.catalogLoading}
                                    catalogError={props.catalogError}
                                />
                            )}
                        />
                    )}
                </>
            )}
            <section className="panel recent-changes-panel">
                <h2>Recent requests</h2>
                {pending && (
                    <p role="status">
                        A role configuration request is pending. Further role changes wait until it finishes
                    </p>
                )}
                {jobs.filter((job) => job.section === section).length === 0 ? (
                    <p className="muted">No recent requests for this section</p>
                ) : (
                    <ul className="request-list">
                        {jobs
                            .filter((job) => job.section === section)
                            .map((job) => (
                                <li key={job.id}>
                                    <strong>
                                        {job.operation.type === "settings"
                                            ? "Settings"
                                            : job.operation.type === "autorole-retire"
                                              ? "Retire autorole"
                                              : job.operation.type === "panel-retire"
                                                ? `Retire ${job.operation.name}`
                                                : job.operation.type === "panel-delete"
                                                  ? `Delete ${job.operation.name}`
                                                  : job.operation.name}
                                    </strong>
                                    : <JobStatus state={job.state} error={job.error} />
                                </li>
                            ))}
                    </ul>
                )}
                <p className="field-help">
                    The bot must be online. Changes expire after 2 minutes. Fluxer permissions or role hierarchy can
                    block a change
                </p>
            </section>
        </div>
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
        <>
            <h3>Reserved user roles</h3>
            <p className="muted">
                Enter an exact user ID, even if the user has not joined yet. On their next join or rejoin, they receive
                these roles in addition to the default roles. Autorole must be enabled, and the human accounts setting
                applies to reservations too
            </p>
            <p className="field-help">
                Saving a reservation does not assign roles immediately. Removing one affects future joins and does not
                remove roles already assigned
            </p>
            {reservations.length === 0 && <p className="muted">No reserved users configured</p>}
            {reservations.map((reservation, index) => (
                <fieldset className="mapping-row" key={keys[index]}>
                    <legend>Reservation {index + 1}</legend>
                    <label>
                        Reserved user ID {index + 1}
                        <input
                            required
                            inputMode="numeric"
                            pattern="[1-9][0-9]{0,18}"
                            maxLength={19}
                            value={reservation.userId}
                            disabled={disabled}
                            onChange={(event) => patch(index, { userId: event.target.value })}
                        />
                    </label>
                    <SearchPicker
                        catalog
                        label={`Roles for reserved user ${index + 1}`}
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
                        className="secondary"
                        disabled={disabled}
                        onClick={() => {
                            removeKey(index)
                            change(reservations.filter((_, i) => i !== index))
                        }}
                    >
                        Remove reservation {index + 1}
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
                Add reserved user
            </button>
            <p className="field-help">
                {`Up to ${ROLES_RESERVATIONS} users, with one to twenty roles per user and one thousand distinct roles across defaults and reservations. Request a change below to save additions, edits or removals`}
            </p>
        </>
    )
}
function publication(values: FormValues): { channelId: string; content: PublishingContent } | undefined {
    if (!values.publish) return
    const channelId = String(values.channelId).trim()
    if (!isId(channelId)) throw new FormInputError("Choose a publication channel")
    return { channelId, content: validateMessage(JSON.parse(String(values.content))) }
}
function PanelFields({
    values,
    edit,
    disabled,
    existing,
    onPostChange,
    featureEnabled,
    publishedChannel,
    posted,
    section,
    catalog,
    catalogLoading,
    catalogError,
}: {
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    existing?: boolean
    onPostChange?: (publish: boolean) => void
    featureEnabled: boolean
    publishedChannel?: string | undefined
    /** A reaction panel posted at its current revision, which may keep, edit or replace its posted message */
    posted?: { exclusive: boolean }
    section: RoleSection
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
}) {
    const mappings = JSON.parse(String(values.mappings)) as RolesMapping[]
    const publishing = Boolean(posted ? values.message === "new" : values.publish)
    useEffect(() => onPostChange?.(publishing), [onPostChange, publishing])
    const channel = publishing ? String(values.channelId) : posted ? publishedChannel : undefined
    const role = (id: string) =>
        catalog?.roles.find((item) => item.id === id)?.name ?? (id ? `Role ${id}` : "Choose a role")
    const { keys, addKey, removeKey } = useRowKeys(mappings.length)
    const changeMappings = (rows: RolesMapping[]) => edit("mappings", JSON.stringify(rows))
    const patch = (index: number, row: Partial<RolesMapping>) =>
        changeMappings(mappings.map((mapping, i) => (i === index ? { ...mapping, ...row } : mapping)))
    return (
        <>
            {!existing && (
                <label>
                    Panel name
                    <input
                        required
                        maxLength={32}
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(event) => edit("name", event.target.value)}
                    />
                </label>
            )}
            {existing && (
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(values.enabled)}
                        disabled={disabled}
                        onChange={(event) => edit("enabled", event.target.checked)}
                    />
                    Panel enabled
                </label>
            )}
            <h3>{section === "verification" ? "Access role mapping" : "Role mappings"}</h3>
            {mappings.map((mapping, index) => (
                <fieldset className="mapping-row" key={keys[index]}>
                    <legend>Mapping {index + 1}</legend>
                    <label>
                        Emoji for mapping {index + 1}
                        <input
                            required
                            maxLength={128}
                            disabled={disabled}
                            value={mapping.emoji}
                            onChange={(event) => patch(index, { emoji: event.target.value })}
                        />
                    </label>
                    <SearchPicker
                        catalog
                        label={`Role for mapping ${index + 1}`}
                        options={selectableRoles(catalog)}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        disabled={disabled}
                        value={mapping.roleId ? [mapping.roleId] : []}
                        onChange={(ids) => patch(index, { roleId: ids[0] ?? "" })}
                    />
                    <details>
                        <summary>Prerequisites and exclusions</summary>
                        <SearchPicker
                            catalog
                            label={`Required roles for mapping ${index + 1}`}
                            options={selectableRoles(catalog)}
                            loading={catalogLoading}
                            allowManual={catalogError}
                            disabled={disabled}
                            multiple
                            value={mapping.prerequisiteRoleIds}
                            onChange={(ids) => patch(index, { prerequisiteRoleIds: ids })}
                        />
                        <SearchPicker
                            catalog
                            label={`Excluded roles for mapping ${index + 1}`}
                            options={selectableRoles(catalog)}
                            loading={catalogLoading}
                            allowManual={catalogError}
                            disabled={disabled}
                            multiple
                            value={mapping.exclusionRoleIds}
                            onChange={(ids) => patch(index, { exclusionRoleIds: ids })}
                        />
                    </details>
                    {section !== "verification" && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={disabled || mappings.length <= 1}
                            onClick={() => {
                                removeKey(index)
                                changeMappings(mappings.filter((_, i) => i !== index))
                            }}
                        >
                            Remove mapping {index + 1}
                        </button>
                    )}
                </fieldset>
            ))}
            {section === "reaction" && (
                <>
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled || mappings.length >= 20}
                        onClick={() => {
                            addKey()
                            changeMappings([...mappings, newMapping()])
                        }}
                    >
                        Add role mapping
                    </button>
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.exclusive)}
                            disabled={disabled}
                            onChange={(event) => edit("exclusive", event.target.checked)}
                        />
                        Allow only one role from this panel
                    </label>
                </>
            )}
            {posted ? (
                <>
                    <label>
                        Posted message
                        <select
                            value={String(values.message)}
                            disabled={disabled}
                            onChange={(event) => edit("message", event.target.value)}
                        >
                            <option value="keep">Keep the posted message</option>
                            <option value="edit">Edit the posted message</option>
                            <option value="new">Post a new panel message</option>
                        </select>
                    </label>
                    {Boolean(values.exclusive) && !posted.exclusive && (
                        <p className="field-help">Switching to one choice needs a new panel message</p>
                    )}
                    <DisclosureCollapse open={values.message === "edit"}>
                        <MessageBuilder
                            value={String(values.content)}
                            disabled={disabled}
                            onChange={(content) => edit("content", content)}
                        />
                    </DisclosureCollapse>
                </>
            ) : (
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(values.publish)}
                        disabled={disabled}
                        onChange={(event) => edit("publish", event.target.checked)}
                    />
                    {existing ? "Publish a new panel message" : "Publish this panel"}
                </label>
            )}
            <DisclosureCollapse open={publishing}>
                <SearchPicker
                    catalog
                    label="Publication channel"
                    options={publicationChannels(catalog)}
                    loading={catalogLoading}
                    allowManual={catalogError}
                    disabled={disabled}
                    value={values.channelId ? [String(values.channelId)] : []}
                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                />
                <MessageBuilder
                    value={String(values.content)}
                    disabled={disabled}
                    onChange={(content) => edit("content", content)}
                />
                <p className="muted">
                    Choose a channel where the bot can send messages and manage panel reactions
                    {existing ? ". The earlier message stays and no longer gives roles" : ""}
                </p>
            </DisclosureCollapse>
            <div className="mapping-row">
                <h3>Member preview</h3>
                <p>
                    {channel
                        ? `In ${catalog?.channels.find((item) => item.id === channel)?.name ?? "channel " + channel}`
                        : publishing
                          ? "Choose a publication channel"
                          : existing && publishedChannel
                            ? "Publish a new message to use changed mappings"
                            : "Draft only · No message will be posted"}
                </p>
                {section === "reaction" && (
                    <span className="field-help">
                        {values.exclusive ? "Choose one role" : "Choose any eligible roles"}
                    </span>
                )}
                <ul className="panel-list">
                    {mappings.map((mapping, index) => (
                        <li key={keys[index]}>
                            <strong>
                                {mapping.emoji || "Choose an emoji"} · {role(mapping.roleId)}
                            </strong>
                            {mapping.prerequisiteRoleIds.length > 0 && (
                                <div>Requires all · {mapping.prerequisiteRoleIds.map(role).join(", ")}</div>
                            )}
                            {mapping.exclusionRoleIds.length > 0 && (
                                <div>Blocked by any · {mapping.exclusionRoleIds.map(role).join(", ")}</div>
                            )}
                        </li>
                    ))}
                </ul>
                {!featureEnabled && (
                    <p className="field-help">
                        {section === "verification" ? "Verification is off" : "Reaction roles are off"}. Enable
                        separately to accept reactions
                    </p>
                )}
                {section === "verification" && !existing && (
                    <p className="field-help">
                        Saving the access role makes rules acceptance a requirement for new autorole grants, even before
                        publication
                    </p>
                )}
                {!values.enabled && <p className="field-help">Panel disabled</p>}
            </div>
        </>
    )
}

function VerificationRoute({
    missingTurnstile,
    panel,
    settings,
    catalog,
    prefix,
}: {
    missingTurnstile: string
    panel: RolesPanel | undefined
    settings: RolesSettings
    catalog: DashboardCatalog | undefined
    prefix: string
}) {
    const mapping = panel?.mappings[0]
    const published = panel?.published
    const channel = catalog?.channels.find((item) => item.id === published?.channelId)
    const role = catalog?.roles.find((item) => item.id === mapping?.roleId)
    const blockers = [
        !settings.verificationEnabled && "Enable verification",
        settings.advancedVerificationEnabled && missingTurnstile && "Finish Turnstile setup",
        !mapping && "Choose an access role and emoji",
        panel?.withdrawing ? "Finish panel withdrawal" : panel && !panel.enabled && "Enable the panel",
        (!published || published.revision !== panel?.revision) && "Publish the current panel",
        catalog && published && !channel && "Check the missing publication channel",
        catalog && mapping && !role && "Check the missing access role",
    ].filter(Boolean)
    return (
        <section className="panel" aria-label="Saved verification route">
            <h2>
                {blockers.length
                    ? "Check verification setup"
                    : settings.advancedVerificationEnabled
                      ? "Rules and visual challenge configured"
                      : "Rules only · CAPTCHA off"}
            </h2>
            {missingTurnstile && (
                <p className="notice" role="status">
                    For the visual challenge, check {missingTurnstile}. Enable it before enrolling testers. Earlier
                    rules acceptance will need to be repeated
                </p>
            )}
            {blockers.length > 0 && <p>{blockers.join(" · ")}</p>}
            {!blockers.length && mapping && published && (
                <p>
                    React with {mapping.emoji} in {channel?.name ?? `channel ${published.channelId}`} →{" "}
                    {settings.advancedVerificationEnabled
                        ? "Open the challenge link in DMs → Complete the web check → "
                        : ""}
                    Request {role?.name ?? `role ${mapping.roleId}`}
                </p>
            )}
            {settings.advancedVerificationEnabled && (
                <p className="field-help">
                    The owner or an Administrator can review a member’s reference with{" "}
                    <code>{prefix}verify review &lt;reference&gt;</code>
                </p>
            )}
            <p className="field-help">
                Saved settings only. The bot checks the live panel, permissions and member eligibility. Role grants
                require DEFCON 3
            </p>
        </section>
    )
}

function JoinPreview({
    draft,
    catalog,
    verification,
    verificationEnabled,
}: {
    draft: FormValues
    catalog: DashboardCatalog | undefined
    verification: RolesPanel | undefined
    verificationEnabled: boolean
}) {
    const defaults = JSON.parse(String(draft.roleIds)) as string[]
    const reservations = JSON.parse(String(draft.reservations)) as RoleReservation[]
    const [selected, setSelected] = useState("")
    const extra = reservations.find((row) => row.userId && row.userId === selected)
    const roles = [...new Set([...defaults, ...(extra?.roleIds ?? [])])]
    const gated = verification && (verification.published || verification.mappings.length > 0)
    return (
        <div className="mapping-row">
            <h3>Join or rejoin preview</h3>
            {reservations.length > 0 && (
                <label>
                    Example member
                    <select value={extra?.userId ?? ""} onChange={(event) => setSelected(event.target.value)}>
                        <option value="">No reservation</option>
                        {reservations.map(
                            (row, index) =>
                                row.userId && (
                                    <option key={index} value={row.userId}>
                                        Reserved user {row.userId}
                                    </option>
                                ),
                        )}
                    </select>
                </label>
            )}
            <p>
                {!draft.enabled
                    ? "Autorole off · No new grants"
                    : roles.length
                      ? `${draft.humansOnly ? "Human accounts" : "Joining accounts"} · ${roles.map((id) => catalog?.roles.find((role) => role.id === id)?.name ?? "Role " + id).join(", ")}`
                      : "No roles selected for this member"}
            </p>
            {gated && (
                <p className="field-help">
                    Default and reserved roles wait for rules acceptance, even when verification is off.
                    {(!verificationEnabled ||
                        !verification.enabled ||
                        verification.withdrawing ||
                        verification.published?.revision !== verification.revision) &&
                        " Check verification setup before new members join"}
                </p>
            )}
        </div>
    )
}
