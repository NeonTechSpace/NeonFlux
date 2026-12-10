import { backupConfigFamilies, type BackupConfigFamily } from "@neonflux/contracts/backup"
import { issuePath } from "@neonflux/contracts/common"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    SettingsTemplateFile,
    TEMPLATE_MAX_BYTES,
    extractAllTemplateReferences,
    matchTemplateCatalog,
    parseIdMapJson,
    type TemplateApplyResult,
    type TemplateCatalogMatch,
    type TemplateMapping,
    type TemplatePreviewDisposition,
    type TemplatePreviewItem,
    type TemplatePreviewResult,
    type TemplateTargetCatalog,
} from "@neonflux/contracts/templates"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from "react"
import { ensureFreshCatalog } from "./catalog"
import { capital, FieldChanges } from "./change-table"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { mentionText } from "./mentions"
import { useAnimatedMount } from "./neonflux-art"
import { requestError } from "./request-error"
import { localTime } from "./time"

type CatalogChannel = DashboardCatalog["channels"][number]
type IdMapData = { roles: Record<string, string>; channels: Record<string, string>; inverted: boolean }

export type TemplatesSettingsProps = Pick<SectionProps, "client" | "sessionToken" | "serverId"> &
    Partial<Pick<SectionProps, "catalog" | "catalogLoading" | "connected" | "refreshCatalog">>

const FAMILY_LABELS: Record<BackupConfigFamily, string> = {
    moderation: "Moderation and safety",
    responses: "Custom commands and autoresponders",
    response: "Saved response",
    automod: "Automod rule",
    publishing: "Drafts and templates",
    draft: "Saved draft or template",
    roles: "Autorole and roles",
    panel: "Role panel",
    greetings: "Greetings",
    tickets: "Tickets",
    ticketCategory: "Ticket category",
    leveling: "Leveling",
    milestones: "Milestones",
    milestoneRoute: "Milestone route",
    suggestions: "Suggestions",
    cleanup: "Message cleanup",
    cleanupPolicy: "Cleanup policy",
    metadata: "Channel logs",
    events: "Events",
    event: "Event",
    schedules: "Schedules",
    schedule: "Schedule",
    general: "General settings",
    analytics: "Analytics",
    voiceGenerator: "Voice generator",
    lfg: "Looking for group",
    rolepicker: "Role picker",
    access: "Member access lists",
    temproles: "Temporary roles",
    onboarding: "Newcomer checklist",
    sticky: "Sticky message",
    commandRule: "Command rule",
    alerts: "Security alerts",
    lockdown: "Server-wide lockdown",
    antinuke: "Anti-nuke",
    helpdesk: "Help desk",
    helpdeskAnswer: "Saved help desk answer",
    showcase: "Showcases",
    profile: "Profiles",
    youtube: "YouTube alerts",
    twitch: "Twitch alerts",
    counters: "Counter channels",
    counter: "Counter channel",
    boards: "Boards",
    board: "Board",
    feeds: "Bluesky and X feeds",
}

const RELOAD_FAMILY_LABELS: Partial<Record<string, string>> = {
    commandrules: "Command rules",
}

const CHANNEL_FAMILY_PREFIX: Partial<Record<BackupConfigFamily, string>> = {
    cleanupPolicy: "Message cleanup in",
    voiceGenerator: "Voice generator",
    sticky: "Sticky message in",
    counter: "Counter in",
}

const ACCESS_NAMES: Partial<Record<string, string>> = {
    rolepicker: "Role picker access",
    showcase: "Showcase access",
    profile: "Profile access",
}

const DISPOSITION_LABELS: Record<TemplatePreviewDisposition, string> = {
    create: "+ Create",
    update: "~ Update",
    unchanged: "= Unchanged",
    blocked: "! Blocked",
    skipped: "= Skipped",
}

const MATCH_STATUS_LABELS = {
    matched: "Matched",
    ambiguous: "Ambiguous",
    unmapped: "Unmapped",
} as const

const plural = (count: number, word: string, words = `${word}s`) => `${count} ${count === 1 ? word : words}`

function formatRoleName(name: string): string {
    return name.startsWith("@") ? name : `@${name}`
}

function channelTypeLabel(type: number): string {
    switch (type) {
        case 0:
            return "Text"
        case 2:
            return "Voice"
        case 4:
            return "Category"
        case 5:
            return "Announcement"
        case 13:
            return "Stage"
        case 15:
            return "Forum"
        case 16:
            return "Media"
        default:
            return "Channel"
    }
}

function compatibleTargetChannels(
    sourceType: number,
    channels: readonly CatalogChannel[],
    selectedId?: string,
): CatalogChannel[] {
    let list: CatalogChannel[]
    if (sourceType === 4) {
        list = channels.filter((channel) => channel.type === 4)
    } else if (sourceType === 2) {
        list = channels.filter((channel) => channel.type === 2)
    } else if (sourceType === 15 || sourceType === 16) {
        list = [
            ...channels.filter((channel) => channel.type === 15 || channel.type === 16),
            ...channels.filter((channel) => channel.type === 0 || channel.type === 5),
        ]
    } else if (sourceType === 0 || sourceType === 5) {
        list = channels.filter((channel) => channel.type === 0 || channel.type === 5)
    } else {
        list = [
            ...channels.filter((channel) => channel.type === sourceType),
            ...channels.filter((channel) => channel.type !== 4 && channel.type !== sourceType),
        ]
    }
    if (selectedId && !list.some((channel) => channel.id === selectedId)) {
        const current = channels.find((channel) => channel.id === selectedId)
        if (current && (current.type === 4) === (sourceType === 4)) list = [current, ...list]
    }
    return list
}

function formatChannelOption(channel: CatalogChannel, categoriesById: ReadonlyMap<string, string>): string {
    const base = channel.type === 4 ? channel.name : `#${channel.name}`
    const parent = channel.parentId ? categoriesById.get(channel.parentId) : undefined
    const withParent = parent ? `${base} in ${parent}` : base
    return channel.type === 0 || channel.type === 4 ? withParent : `${withParent} (${channelTypeLabel(channel.type)})`
}

function toTargetCatalog(serverId: string, catalog?: DashboardCatalog): TemplateTargetCatalog {
    const targetServerId = catalog?.serverId ?? serverId
    return {
        serverId: targetServerId,
        roles: (catalog?.roles ?? []).map((role) => ({
            id: role.id,
            name: role.name,
            isEveryone: role.id === targetServerId,
        })),
        channels: (catalog?.channels ?? []).map((channel) => ({
            id: channel.id,
            name: channel.name,
            type: channel.type,
            ...(channel.parentId !== undefined ? { parentId: channel.parentId } : {}),
        })),
    }
}

function decodeTemplateFile(raw: unknown): { ok: true; template: SettingsTemplateFile } | { ok: false; error: string } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return { ok: false, error: "Template file must be a JSON object" }
    const record = raw as Record<string, unknown>
    if (record.format !== SETTINGS_TEMPLATE_FORMAT)
        return { ok: false, error: `Unsupported template format. Expected ${SETTINGS_TEMPLATE_FORMAT}` }
    if (record.version !== SETTINGS_TEMPLATE_VERSION)
        return { ok: false, error: `Unsupported template version. Expected version ${SETTINGS_TEMPLATE_VERSION}` }
    const path = issuePath(SettingsTemplateFile, raw)
    if (path !== undefined) {
        return {
            ok: false,
            error:
                path.length > 0
                    ? `Invalid settings template at ${path.map(String).join(".")}`
                    : "Template file contains duplicate roles, channels or setting entries",
        }
    }
    return { ok: true, template: raw as SettingsTemplateFile }
}

function readFileText(file: File): Promise<string> {
    if (typeof file.text === "function") return file.text()
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
        reader.onerror = () => reject(reader.error ?? new Error("Could not read file"))
        reader.readAsText(file)
    })
}

function formatPreviewItemTitle(item: TemplatePreviewItem, catalog?: DashboardCatalog): string {
    const channelPrefix = CHANNEL_FAMILY_PREFIX[item.family]
    if (channelPrefix) return `${channelPrefix} ${mentionText(`<#${item.targetId}>`, catalog)}`
    if (item.family === "access") return ACCESS_NAMES[item.targetId] ?? `${capital(item.targetId)} access`
    const familyName = FAMILY_LABELS[item.family]
    return item.targetId === item.family ? familyName : `${familyName}: ${item.targetId}`
}

/** Portable cross-server settings templates: export, role and channel mapping, dry-run preview and owner apply */
export function TemplatesSettingsSection({
    client,
    sessionToken,
    serverId,
    catalog,
    catalogLoading = false,
    connected = true,
}: TemplatesSettingsProps) {
    const [exporting, setExporting] = useState(false)
    const [exportError, setExportError] = useState<string | null>(null)
    const [exportSummary, setExportSummary] = useState<{
        filename: string
        items: number
        roles: number
        channels: number
        stripped: string[]
    } | null>(null)

    const [importing, setImporting] = useState(false)
    const [importError, setImportError] = useState<string | null>(null)
    const [template, setTemplate] = useState<SettingsTemplateFile | null>(null)
    const [idMap, setIdMap] = useState<IdMapData | null>(null)
    const [idMapStatus, setIdMapStatus] = useState<string | null>(null)
    const [idMapError, setIdMapError] = useState<string | null>(null)
    const [roleMappings, setRoleMappings] = useState<Record<string, string>>({})
    const [channelMappings, setChannelMappings] = useState<Record<string, string>>({})
    const [matchResult, setMatchResult] = useState<TemplateCatalogMatch | null>(null)
    const [selectedFamilies, setSelectedFamilies] = useState<BackupConfigFamily[]>([])

    const [previewing, setPreviewing] = useState(false)
    const [previewError, setPreviewError] = useState<string | null>(null)
    const [previewResult, setPreviewResult] = useState<TemplatePreviewResult | null>(null)
    const [previewStale, setPreviewStale] = useState(false)

    const [ownerConfirmed, setOwnerConfirmed] = useState(false)
    const [applying, setApplying] = useState(false)
    const [applyError, setApplyError] = useState<string | null>(null)
    const [applyResult, setApplyResult] = useState<TemplateApplyResult | null>(null)

    const exportSummaryPresence = useAnimatedMount(Boolean(exportSummary), 240)
    const lastExportSummaryRef = useRef(exportSummary)
    if (exportSummary) lastExportSummaryRef.current = exportSummary
    else if (!exportSummaryPresence.mounted) lastExportSummaryRef.current = null

    const templateMappingPresence = useAnimatedMount(Boolean(template), 240)
    const templatePreviewPanelPresence = useAnimatedMount(Boolean(template), 240)
    const lastTemplateRef = useRef<SettingsTemplateFile | null>(null)
    if (template) lastTemplateRef.current = template
    else if (!templateMappingPresence.mounted && !templatePreviewPanelPresence.mounted) lastTemplateRef.current = null

    const previewStalePresence = useAnimatedMount(previewStale, 240)

    const previewResultPresence = useAnimatedMount(Boolean(previewResult), 240)
    const lastPreviewResultRef = useRef<TemplatePreviewResult | null>(null)
    if (previewResult) lastPreviewResultRef.current = previewResult
    else if (!previewResultPresence.mounted) lastPreviewResultRef.current = null

    const applyResultPresence = useAnimatedMount(Boolean(applyResult), 240)
    const lastApplyResultRef = useRef<TemplateApplyResult | null>(null)
    if (applyResult) lastApplyResultRef.current = applyResult
    else if (!applyResultPresence.mounted) lastApplyResultRef.current = null

    const mountedRef = useRef(true)
    const exportingRef = useRef(false)
    const previewingRef = useRef(false)
    const applyingRef = useRef(false)
    const previewSeqRef = useRef(0)
    const previewRunRef = useRef(0)
    const fileSeqRef = useRef(0)
    const editedMappingsRef = useRef(false)
    const matchedCatalogRef = useRef<DashboardCatalog | undefined>(undefined)
    const revokeTimersRef = useRef<Array<{ timer: number; url: string }>>([])

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            exportingRef.current = false
            previewingRef.current = false
            applyingRef.current = false
            previewSeqRef.current++
            previewRunRef.current++
            fileSeqRef.current++
            for (const entry of revokeTimersRef.current) {
                window.clearTimeout(entry.timer)
                URL.revokeObjectURL(entry.url)
            }
            revokeTimersRef.current = []
        }
    }, [])

    const targetCatalog = useMemo(() => toTargetCatalog(serverId, catalog), [serverId, catalog])
    const categoriesById = useMemo(
        () =>
            new Map(
                (catalog?.channels ?? [])
                    .filter((channel) => channel.type === 4)
                    .map((channel) => [channel.id, channel.name]),
            ),
        [catalog],
    )

    // When the server catalog finishes loading after a template is imported, auto-match once unless mappings were already edited
    useEffect(() => {
        if (!template || !catalog) return
        if (matchedCatalogRef.current === catalog || editedMappingsRef.current) return
        matchedCatalogRef.current = catalog
        const nextMatch = matchTemplateCatalog(template, targetCatalog, idMap ?? undefined)
        setMatchResult(nextMatch)
        setRoleMappings({ ...nextMatch.suggestedMapping.roles })
        setChannelMappings({ ...nextMatch.suggestedMapping.channels })
    }, [template, catalog, targetCatalog, idMap])

    const { templateFamilies, familyCounts } = useMemo(() => {
        if (!template)
            return { templateFamilies: [] as BackupConfigFamily[], familyCounts: new Map<BackupConfigFamily, number>() }
        const counts = new Map<BackupConfigFamily, number>()
        for (const item of template.items) counts.set(item.family, (counts.get(item.family) ?? 0) + 1)
        const ordered = backupConfigFamilies.filter((family) => counts.has(family))
        return { templateFamilies: ordered, familyCounts: counts }
    }, [template])

    const selectedFamilySet = useMemo(() => new Set(selectedFamilies), [selectedFamilies])
    const roleMatchById = useMemo(
        () => new Map((matchResult?.roles ?? []).map((entry) => [entry.sourceId, entry])),
        [matchResult],
    )
    const channelMatchById = useMemo(
        () => new Map((matchResult?.channels ?? []).map((entry) => [entry.sourceId, entry])),
        [matchResult],
    )

    const invalidatePreview = () => {
        previewSeqRef.current++
        if (previewResult) setPreviewStale(true)
        setPreviewResult(null)
        setPreviewError(null)
        setOwnerConfirmed(false)
        setApplyResult(null)
        setApplyError(null)
    }

    const buildMapping = (): TemplateMapping => ({
        roles: roleMappings,
        channels: channelMappings,
        ...(selectedFamilies.length < templateFamilies.length ? { families: selectedFamilies } : {}),
    })

    const handleExport = async () => {
        if (!connected || exportingRef.current || applyingRef.current) return
        exportingRef.current = true
        setExporting(true)
        setExportError(null)
        try {
            await ensureFreshCatalog(client, sessionToken, serverId)
            if (!mountedRef.current) return
            const exported = await client.action(dashboardApi.templateExport, { sessionToken, serverId })
            if (!mountedRef.current) return
            const filename = `neonflux-settings-template-${serverId}.json`
            if (typeof URL.createObjectURL === "function") {
                const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" })
                const url = URL.createObjectURL(blob)
                const anchor = document.createElement("a")
                anchor.href = url
                anchor.download = filename
                document.body.appendChild(anchor)
                anchor.click()
                anchor.remove()
                const timer = window.setTimeout(() => {
                    URL.revokeObjectURL(url)
                    revokeTimersRef.current = revokeTimersRef.current.filter((entry) => entry.timer !== timer)
                }, 1000)
                revokeTimersRef.current.push({ timer, url })
            }
            setExportSummary({
                filename,
                items: exported.items.length,
                roles: exported.roles.length,
                channels: exported.channels.length,
                stripped: exported.stripped,
            })
        } catch (error) {
            if (mountedRef.current) setExportError(requestError(error, "Could not export settings template"))
        } finally {
            exportingRef.current = false
            if (mountedRef.current) setExporting(false)
        }
    }

    const handleTemplateFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const input = event.target
        const file = input.files?.[0]
        input.value = ""
        if (!file || previewingRef.current || applyingRef.current) return
        const fileSeq = ++fileSeqRef.current
        previewSeqRef.current++
        setImportError(null)
        setIdMapError(null)
        setIdMapStatus(null)
        if (file.size > TEMPLATE_MAX_BYTES) {
            setImportError("Template file exceeds the 1.5 MB size limit")
            return
        }
        setImporting(true)
        try {
            const text = await readFileText(file)
            if (!mountedRef.current || fileSeqRef.current !== fileSeq) return
            if (new TextEncoder().encode(text).byteLength > TEMPLATE_MAX_BYTES) {
                setImportError("Template file exceeds the 1.5 MB size limit")
                return
            }
            let parsed: unknown
            try {
                parsed = JSON.parse(text)
            } catch {
                setImportError("Template file is not valid JSON")
                return
            }
            const decoded = decodeTemplateFile(parsed)
            if (!decoded.ok) {
                setImportError(decoded.error)
                return
            }
            const nextTemplate = decoded.template
            extractAllTemplateReferences(nextTemplate.items)
            const nextMatch = matchTemplateCatalog(nextTemplate, targetCatalog)
            const includedFamilies = backupConfigFamilies.filter((family) =>
                nextTemplate.items.some((item) => item.family === family),
            )
            editedMappingsRef.current = false
            matchedCatalogRef.current = catalog
            previewSeqRef.current++
            setTemplate(nextTemplate)
            setIdMap(null)
            setMatchResult(nextMatch)
            setRoleMappings({ ...nextMatch.suggestedMapping.roles })
            setChannelMappings({ ...nextMatch.suggestedMapping.channels })
            setSelectedFamilies(includedFamilies)
            setPreviewResult(null)
            setPreviewError(null)
            setPreviewStale(false)
            setOwnerConfirmed(false)
            setApplyResult(null)
            setApplyError(null)
        } catch {
            if (mountedRef.current && fileSeqRef.current === fileSeq) setImportError("Template file could not be read")
        } finally {
            if (mountedRef.current && fileSeqRef.current === fileSeq) setImporting(false)
        }
    }

    const handleIdMapFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const input = event.target
        const file = input.files?.[0]
        input.value = ""
        if (!file || !template || previewingRef.current || applyingRef.current) return
        const fileSeq = ++fileSeqRef.current
        previewSeqRef.current++
        setIdMapError(null)
        setIdMapStatus(null)
        if (file.size > TEMPLATE_MAX_BYTES) {
            setIdMapError("ID map file exceeds the 1.5 MB size limit")
            return
        }
        try {
            const text = await readFileText(file)
            if (!mountedRef.current || fileSeqRef.current !== fileSeq) return
            if (new TextEncoder().encode(text).byteLength > TEMPLATE_MAX_BYTES) {
                setIdMapError("ID map file exceeds the 1.5 MB size limit")
                return
            }
            let parsed: unknown
            try {
                parsed = JSON.parse(text)
            } catch {
                setIdMapError("ID map file is not valid JSON")
                return
            }
            const refs = extractAllTemplateReferences(template.items)
            const refSets = {
                roles: new Set([...template.roles.map((role) => role.id), ...refs.roles.map((role) => role.id)]),
                channels: new Set([
                    ...template.channels.map((channel) => channel.id),
                    ...refs.channels.map((channel) => channel.id),
                ]),
            }
            let parsedMap: IdMapData
            try {
                parsedMap = parseIdMapJson(parsed, template.sourceServerId, serverId, refSets)
            } catch (error) {
                setIdMapError(error instanceof Error ? error.message : "ID map file is invalid")
                return
            }
            const nextMatch = matchTemplateCatalog(template, targetCatalog, parsedMap)
            editedMappingsRef.current = true
            matchedCatalogRef.current = catalog
            setIdMap(parsedMap)
            setMatchResult(nextMatch)
            setRoleMappings({ ...nextMatch.suggestedMapping.roles })
            setChannelMappings({ ...nextMatch.suggestedMapping.channels })
            setIdMapStatus(parsedMap.inverted ? "Loaded ID map (reversed)" : "Loaded ID map")
            invalidatePreview()
        } catch {
            if (mountedRef.current && fileSeqRef.current === fileSeq) setIdMapError("ID map file could not be read")
        }
    }

    const handleRoleMappingChange = (sourceId: string, targetId: string) => {
        editedMappingsRef.current = true
        setRoleMappings((current) => {
            const next = { ...current }
            if (targetId) next[sourceId] = targetId
            else delete next[sourceId]
            return next
        })
        invalidatePreview()
    }

    const handleChannelMappingChange = (sourceId: string, targetId: string) => {
        editedMappingsRef.current = true
        setChannelMappings((current) => {
            const next = { ...current }
            if (targetId) next[sourceId] = targetId
            else delete next[sourceId]
            return next
        })
        invalidatePreview()
    }

    const toggleFamily = (family: BackupConfigFamily, checked: boolean) => {
        setSelectedFamilies((current) => {
            const next = new Set(current)
            if (checked) next.add(family)
            else next.delete(family)
            return templateFamilies.filter((item) => next.has(item))
        })
        invalidatePreview()
    }

    const handlePreview = async () => {
        if (!connected || !template || selectedFamilies.length === 0 || previewingRef.current || applyingRef.current)
            return
        previewingRef.current = true
        const runId = ++previewRunRef.current
        const seq = ++previewSeqRef.current
        setPreviewing(true)
        setPreviewError(null)
        setPreviewStale(false)
        setOwnerConfirmed(false)
        setApplyResult(null)
        setApplyError(null)
        try {
            await ensureFreshCatalog(client, sessionToken, serverId)
            if (!mountedRef.current || previewSeqRef.current !== seq) return
            const result = await client.action(dashboardApi.templatePreview, {
                sessionToken,
                serverId,
                template,
                mapping: buildMapping(),
            })
            if (mountedRef.current && previewSeqRef.current === seq) setPreviewResult(result)
        } catch (error) {
            if (mountedRef.current && previewSeqRef.current === seq) {
                setPreviewError(requestError(error, "Could not preview settings template"))
            }
        } finally {
            if (previewRunRef.current === runId) {
                previewingRef.current = false
                if (mountedRef.current) setPreviewing(false)
            }
        }
    }

    const handleApply = async () => {
        if (
            !connected ||
            !template ||
            !previewResult ||
            !previewResult.canApply ||
            !ownerConfirmed ||
            applyingRef.current ||
            previewingRef.current ||
            exportingRef.current
        )
            return
        applyingRef.current = true
        setApplying(true)
        setApplyError(null)
        try {
            await ensureFreshCatalog(client, sessionToken, serverId)
            if (!mountedRef.current) return
            const result = await client.action(dashboardApi.templateApply, {
                sessionToken,
                serverId,
                template,
                mapping: buildMapping(),
                previewToken: previewResult.previewToken,
            })
            if (!mountedRef.current) return
            setApplyResult(result)
            setPreviewResult(null)
            setOwnerConfirmed(false)
        } catch (error) {
            if (mountedRef.current) setApplyError(requestError(error, "Could not apply settings template"))
        } finally {
            applyingRef.current = false
            if (mountedRef.current) setApplying(false)
        }
    }

    const shownExportSummary = exportSummary ?? lastExportSummaryRef.current
    const shownTemplate = template ?? lastTemplateRef.current
    const shownPreviewResult = previewResult ?? lastPreviewResultRef.current
    const shownApplyResult = applyResult ?? lastApplyResultRef.current

    const mappedRoleCount = shownTemplate
        ? shownTemplate.roles.filter((role) => Boolean(roleMappings[role.id])).length
        : 0
    const mappedChannelCount = shownTemplate
        ? shownTemplate.channels.filter((channel) => Boolean(channelMappings[channel.id])).length
        : 0
    const applicableCount = shownPreviewResult
        ? shownPreviewResult.summary.create + shownPreviewResult.summary.update
        : 0

    return (
        <div className="role-section">
            <section className="panel" aria-labelledby="templates-export-title">
                <h2 id="templates-export-title">Export settings template</h2>
                <p className="muted">
                    Download this server's settings as a template file without member data, messages, secrets, or user
                    IDs
                </p>
                {exportError && (
                    <p className="notice error" role="alert">
                        {exportError}
                    </p>
                )}
                {exportSummaryPresence.mounted && shownExportSummary && (
                    <div
                        className="disclosure-collapse"
                        data-state={exportSummaryPresence.state}
                        aria-hidden={exportSummaryPresence.isClosing || undefined}
                        inert={exportSummaryPresence.isClosing ? true : undefined}
                        onTransitionEnd={exportSummaryPresence.onTransitionEnd}
                    >
                        <div className="disclosure-collapse-inner">
                            <div className="notice auto-merge-note" role="status">
                                <p>
                                    Exported <code>{shownExportSummary.filename}</code>:{" "}
                                    {plural(shownExportSummary.items, "setting")},{" "}
                                    {plural(shownExportSummary.roles, "role")} and{" "}
                                    {plural(shownExportSummary.channels, "channel")}
                                </p>
                                {shownExportSummary.stripped.length > 0 && (
                                    <p>
                                        Stripped personal or server-specific fields:{" "}
                                        {shownExportSummary.stripped.join(", ")}
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>
                )}
                <div className="actions">
                    <button
                        type="button"
                        data-saving={exporting ? "true" : undefined}
                        disabled={exporting || applying || !connected}
                        onClick={() => void handleExport()}
                    >
                        {exporting ? "Exporting…" : "Export settings template"}
                    </button>
                </div>
            </section>

            <section className="panel" aria-labelledby="templates-import-title">
                <h2 id="templates-import-title">Import and map template</h2>
                <p className="muted">
                    Upload a settings template file to match roles and channels onto this server before previewing
                </p>
                <div className="list-row">
                    <label>
                        Choose template JSON
                        <input
                            type="file"
                            accept=".json,application/json"
                            disabled={importing || previewing || applying}
                            onChange={(event) => void handleTemplateFile(event)}
                        />
                    </label>
                    {template && (
                        <label>
                            Load ID map JSON (optional)
                            <input
                                type="file"
                                accept=".json,application/json"
                                disabled={importing || previewing || applying}
                                onChange={(event) => void handleIdMapFile(event)}
                            />
                        </label>
                    )}
                </div>

                {importError && (
                    <p className="notice error" role="alert">
                        {importError}
                    </p>
                )}
                {idMapError && (
                    <p className="notice error" role="alert">
                        {idMapError}
                    </p>
                )}
                {idMapStatus && (
                    <p className="notice auto-merge-note" role="status">
                        {idMapStatus}
                    </p>
                )}

                {templateMappingPresence.mounted && shownTemplate && (
                    <div
                        className="disclosure-collapse"
                        data-state={templateMappingPresence.state}
                        aria-hidden={templateMappingPresence.isClosing || undefined}
                        inert={templateMappingPresence.isClosing ? true : undefined}
                        onTransitionEnd={templateMappingPresence.onTransitionEnd}
                    >
                        <div className="disclosure-collapse-inner">
                            <ul className="restore-counts" aria-label="Template metadata">
                                <li>
                                    Source:{" "}
                                    {shownTemplate.sourceServerName
                                        ? `${shownTemplate.sourceServerName} (${shownTemplate.sourceServerId})`
                                        : shownTemplate.sourceServerId}
                                </li>
                                <li>Exported: {localTime(shownTemplate.exportedAt)}</li>
                                <li>{plural(shownTemplate.items.length, "setting")}</li>
                                {shownTemplate.roles.length > 0 && (
                                    <li>
                                        Roles: {mappedRoleCount} of {shownTemplate.roles.length} mapped
                                    </li>
                                )}
                                {shownTemplate.channels.length > 0 && (
                                    <li>
                                        Channels: {mappedChannelCount} of {shownTemplate.channels.length} mapped
                                    </li>
                                )}
                            </ul>

                            {catalogLoading && !catalog && (
                                <p className="muted" role="status">
                                    Loading server roles and channels…
                                </p>
                            )}

                            {templateFamilies.length > 0 && (
                                <div>
                                    <div className="panel-heading">
                                        <h3>Setting families</h3>
                                        <div className="paste-rows-actions">
                                            <button
                                                type="button"
                                                className="secondary"
                                                disabled={
                                                    previewing ||
                                                    applying ||
                                                    selectedFamilies.length === templateFamilies.length
                                                }
                                                onClick={() => {
                                                    setSelectedFamilies([...templateFamilies])
                                                    invalidatePreview()
                                                }}
                                            >
                                                Select all
                                            </button>
                                            <button
                                                type="button"
                                                className="secondary"
                                                disabled={previewing || applying || selectedFamilies.length === 0}
                                                onClick={() => {
                                                    setSelectedFamilies([])
                                                    invalidatePreview()
                                                }}
                                            >
                                                Clear
                                            </button>
                                        </div>
                                    </div>
                                    <div className="restore-counts" role="group" aria-label="Included setting families">
                                        {templateFamilies.map((family) => {
                                            const count = familyCounts.get(family) ?? 0
                                            return (
                                                <label key={family} className="inline-field">
                                                    <input
                                                        type="checkbox"
                                                        className="confirm-check"
                                                        checked={selectedFamilySet.has(family)}
                                                        disabled={previewing || applying}
                                                        onChange={(event) => toggleFamily(family, event.target.checked)}
                                                    />
                                                    <span>
                                                        {FAMILY_LABELS[family]}
                                                        {count > 1 ? ` (${count})` : ""}
                                                    </span>
                                                </label>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}

                            {shownTemplate.roles.length > 0 && (
                                <div>
                                    <h3>Role mapping</h3>
                                    <table className="audit-table">
                                        <thead>
                                            <tr>
                                                <th>Source role</th>
                                                <th>Status</th>
                                                <th>Target role</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {shownTemplate.roles.map((roleRef) => {
                                                const selectedId = roleMappings[roleRef.id] ?? ""
                                                const match = roleMatchById.get(roleRef.id)
                                                const status = selectedId
                                                    ? "matched"
                                                    : match?.status === "ambiguous"
                                                      ? "ambiguous"
                                                      : "unmapped"
                                                const displayName = formatRoleName(roleRef.name)
                                                return (
                                                    <tr key={roleRef.id}>
                                                        <td data-label="Source role">
                                                            <strong>{displayName}</strong>
                                                            <span className="field-help">{roleRef.id}</span>
                                                        </td>
                                                        <td data-label="Status">
                                                            <span
                                                                className={
                                                                    status === "matched"
                                                                        ? "restore-badge"
                                                                        : "restore-badge strong"
                                                                }
                                                                data-action={
                                                                    status === "matched" ? "matched" : undefined
                                                                }
                                                            >
                                                                {MATCH_STATUS_LABELS[status]}
                                                            </span>
                                                            {status === "ambiguous" && match && (
                                                                <span className="field-help">
                                                                    {plural(
                                                                        match.candidates.length,
                                                                        "match",
                                                                        "matches",
                                                                    )}{" "}
                                                                    by name
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td data-label="Target role">
                                                            <select
                                                                aria-label={`Target role for ${displayName}`}
                                                                value={selectedId}
                                                                disabled={previewing || applying}
                                                                onChange={(event) =>
                                                                    handleRoleMappingChange(
                                                                        roleRef.id,
                                                                        event.target.value,
                                                                    )
                                                                }
                                                            >
                                                                <option value="">Leave unmapped</option>
                                                                {(catalog?.roles ?? []).map((role) => (
                                                                    <option key={role.id} value={role.id}>
                                                                        {formatRoleName(role.name)}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </td>
                                                    </tr>
                                                )
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            {shownTemplate.channels.length > 0 && (
                                <div>
                                    <h3>Channel mapping</h3>
                                    <table className="audit-table">
                                        <thead>
                                            <tr>
                                                <th>Source channel</th>
                                                <th>Status</th>
                                                <th>Target channel</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {shownTemplate.channels.map((channelRef) => {
                                                const selectedId = channelMappings[channelRef.id] ?? ""
                                                const match = channelMatchById.get(channelRef.id)
                                                const status = selectedId
                                                    ? "matched"
                                                    : match?.status === "ambiguous"
                                                      ? "ambiguous"
                                                      : "unmapped"
                                                const displayName =
                                                    channelRef.type === 4 ? channelRef.name : `#${channelRef.name}`
                                                const options = compatibleTargetChannels(
                                                    channelRef.type,
                                                    catalog?.channels ?? [],
                                                    selectedId || undefined,
                                                )
                                                return (
                                                    <tr key={channelRef.id}>
                                                        <td data-label="Source channel">
                                                            <strong>{displayName}</strong>
                                                            <span className="field-help">
                                                                {channelTypeLabel(channelRef.type)}
                                                                {channelRef.parentName
                                                                    ? ` in ${channelRef.parentName}`
                                                                    : ""}{" "}
                                                                · {channelRef.id}
                                                            </span>
                                                        </td>
                                                        <td data-label="Status">
                                                            <span
                                                                className={
                                                                    status === "matched"
                                                                        ? "restore-badge"
                                                                        : "restore-badge strong"
                                                                }
                                                                data-action={
                                                                    status === "matched" ? "matched" : undefined
                                                                }
                                                            >
                                                                {MATCH_STATUS_LABELS[status]}
                                                            </span>
                                                            {status === "ambiguous" && match && (
                                                                <span className="field-help">
                                                                    {plural(
                                                                        match.candidates.length,
                                                                        "match",
                                                                        "matches",
                                                                    )}{" "}
                                                                    by name
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td data-label="Target channel">
                                                            <select
                                                                aria-label={`Target channel for ${displayName}`}
                                                                value={selectedId}
                                                                disabled={previewing || applying}
                                                                onChange={(event) =>
                                                                    handleChannelMappingChange(
                                                                        channelRef.id,
                                                                        event.target.value,
                                                                    )
                                                                }
                                                            >
                                                                <option value="">Leave unmapped</option>
                                                                {options.map((channel) => (
                                                                    <option key={channel.id} value={channel.id}>
                                                                        {formatChannelOption(channel, categoriesById)}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </td>
                                                    </tr>
                                                )
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </section>

            {templatePreviewPanelPresence.mounted && shownTemplate && (
                <div
                    className="disclosure-collapse"
                    data-state={templatePreviewPanelPresence.state}
                    aria-hidden={templatePreviewPanelPresence.isClosing || undefined}
                    inert={templatePreviewPanelPresence.isClosing ? true : undefined}
                    onTransitionEnd={templatePreviewPanelPresence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <section className="panel" aria-labelledby="templates-preview-title">
                            <h2 id="templates-preview-title">Preview and apply</h2>
                            <p className="muted">Preview changes and warnings before applying them to this server</p>
                            <div className="actions">
                                <button
                                    type="button"
                                    data-saving={previewing ? "true" : undefined}
                                    disabled={!connected || previewing || applying || selectedFamilies.length === 0}
                                    onClick={() => void handlePreview()}
                                >
                                    {previewing ? "Previewing…" : "Preview changes"}
                                </button>
                                {selectedFamilies.length === 0 && (
                                    <span className="muted">Select at least one setting family to preview</span>
                                )}
                            </div>

                            {previewStalePresence.mounted && (
                                <div
                                    className="disclosure-collapse"
                                    data-state={previewStalePresence.state}
                                    aria-hidden={previewStalePresence.isClosing || undefined}
                                    inert={previewStalePresence.isClosing ? true : undefined}
                                    onTransitionEnd={previewStalePresence.onTransitionEnd}
                                >
                                    <div className="disclosure-collapse-inner">
                                        <p className="notice" role="status">
                                            Mappings or filters changed. Run Preview changes again before applying
                                        </p>
                                    </div>
                                </div>
                            )}

                            {previewError && (
                                <p className="notice error" role="alert">
                                    {previewError}
                                </p>
                            )}

                            {previewResultPresence.mounted && shownPreviewResult && (
                                <div
                                    className="disclosure-collapse"
                                    data-state={previewResultPresence.state}
                                    aria-hidden={previewResultPresence.isClosing || undefined}
                                    inert={previewResultPresence.isClosing ? true : undefined}
                                    onTransitionEnd={previewResultPresence.onTransitionEnd}
                                >
                                    <div className="disclosure-collapse-inner">
                                        <ul className="restore-counts" aria-label="Preview summary">
                                            <li>Create: {shownPreviewResult.summary.create}</li>
                                            <li>Update: {shownPreviewResult.summary.update}</li>
                                            <li>Unchanged: {shownPreviewResult.summary.unchanged}</li>
                                            <li>Blocked: {shownPreviewResult.summary.blocked}</li>
                                            <li>Skipped: {shownPreviewResult.summary.skipped}</li>
                                        </ul>

                                        {shownPreviewResult.warnings.length > 0 && (
                                            <div className="notice restore-attention" role="status">
                                                <h3>Preview warnings</h3>
                                                <ul>
                                                    {shownPreviewResult.warnings.map((warning, index) => (
                                                        <li key={`${index}:${warning}`}>
                                                            {mentionText(warning, catalog)}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        {shownPreviewResult.items.length > 0 && (
                                            <ol className="restore-list">
                                                {shownPreviewResult.items.map((item, index) => {
                                                    const rowTone =
                                                        item.disposition === "blocked"
                                                            ? "blocked"
                                                            : item.disposition === "skipped" ||
                                                                item.disposition === "unchanged"
                                                              ? "skip"
                                                              : item.disposition
                                                    return (
                                                        <li
                                                            key={`${item.family}:${item.sourceId}:${item.targetId}`}
                                                            className={`restore-row ${rowTone}`}
                                                            style={{ "--i": index } as CSSProperties}
                                                        >
                                                            <div className="restore-head">
                                                                <strong>{formatPreviewItemTitle(item, catalog)}</strong>
                                                                <span
                                                                    className={
                                                                        item.disposition === "blocked"
                                                                            ? "restore-badge strong"
                                                                            : "restore-badge"
                                                                    }
                                                                    data-action={
                                                                        item.disposition === "unchanged" ||
                                                                        item.disposition === "skipped"
                                                                            ? "matched"
                                                                            : item.disposition
                                                                    }
                                                                >
                                                                    {DISPOSITION_LABELS[item.disposition]}
                                                                </span>
                                                            </div>
                                                            {item.reason && <p>{mentionText(item.reason, catalog)}</p>}
                                                            {item.warning && (
                                                                <p>
                                                                    <strong>Warning:</strong>{" "}
                                                                    {mentionText(item.warning, catalog)}
                                                                </p>
                                                            )}
                                                            {item.changes && item.changes.length > 0 && (
                                                                <details open>
                                                                    <summary>
                                                                        {plural(item.changes.length, "field change")}
                                                                    </summary>
                                                                    <FieldChanges
                                                                        fields={item.changes}
                                                                        names={catalog}
                                                                    />
                                                                </details>
                                                            )}
                                                        </li>
                                                    )
                                                })}
                                            </ol>
                                        )}

                                        {!shownPreviewResult.canApply ? (
                                            <>
                                                <p className="notice" role="status">
                                                    Only the server owner can apply a settings template. Managers can
                                                    export and preview changes
                                                </p>
                                                <div className="actions">
                                                    <button type="button" disabled>
                                                        Apply template
                                                    </button>
                                                </div>
                                            </>
                                        ) : applicableCount === 0 ? (
                                            <>
                                                <p className="muted">No changes to apply from this preview</p>
                                                <div className="actions">
                                                    <button type="button" disabled>
                                                        Apply template
                                                    </button>
                                                </div>
                                            </>
                                        ) : (
                                            <>
                                                <label>
                                                    <input
                                                        type="checkbox"
                                                        className="confirm-check"
                                                        checked={ownerConfirmed}
                                                        disabled={previewing || applying || !connected}
                                                        onChange={(event) => setOwnerConfirmed(event.target.checked)}
                                                    />
                                                    <span>
                                                        I reviewed the changes and warnings above and want to apply them
                                                        to this server
                                                    </span>
                                                </label>
                                                <div className="actions">
                                                    <button
                                                        type="button"
                                                        data-saving={applying ? "true" : undefined}
                                                        disabled={
                                                            !ownerConfirmed ||
                                                            previewing ||
                                                            applying ||
                                                            exporting ||
                                                            !connected
                                                        }
                                                        onClick={() => void handleApply()}
                                                    >
                                                        {applying ? "Applying…" : "Apply template"}
                                                    </button>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}

                            {applyError && (
                                <p className="notice error" role="alert">
                                    {applyError}
                                </p>
                            )}

                            {applyResultPresence.mounted && shownApplyResult && (
                                <div
                                    className="disclosure-collapse"
                                    data-state={applyResultPresence.state}
                                    aria-hidden={applyResultPresence.isClosing || undefined}
                                    inert={applyResultPresence.isClosing ? true : undefined}
                                    onTransitionEnd={applyResultPresence.onTransitionEnd}
                                >
                                    <div className="disclosure-collapse-inner">
                                        <div className="notice auto-merge-note" role="status">
                                            <p>
                                                Applied {plural(shownApplyResult.applied, "setting")}:{" "}
                                                {shownApplyResult.created} created, {shownApplyResult.updated} updated,{" "}
                                                {shownApplyResult.unchanged} unchanged, {shownApplyResult.skipped}{" "}
                                                skipped, {shownApplyResult.blocked} blocked
                                            </p>
                                            {shownApplyResult.reloadedFamilies.length > 0 && (
                                                <p>
                                                    Updated features:{" "}
                                                    {shownApplyResult.reloadedFamilies
                                                        .map(
                                                            (family) =>
                                                                RELOAD_FAMILY_LABELS[family] ??
                                                                FAMILY_LABELS[family as BackupConfigFamily] ??
                                                                capital(family),
                                                        )
                                                        .join(", ")}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </section>
                    </div>
                </div>
            )}
        </div>
    )
}
