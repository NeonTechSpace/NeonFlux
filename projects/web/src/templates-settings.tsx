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
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react"
import { ensureFreshCatalog } from "./catalog"
import { capital, ChangeRow, FieldChanges, type ChangeKind } from "./change-table"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { mentionText } from "./mentions"
import { useAnimatedMount } from "./neonflux-art"
import { requestError } from "./request-error"

type CatalogChannel = DashboardCatalog["channels"][number]
type IdMapData = { roles: Record<string, string>; channels: Record<string, string>; inverted: boolean }

export type TemplatesSettingsProps = Pick<SectionProps, "client" | "sessionToken" | "serverId"> &
    Partial<Pick<SectionProps, "catalog" | "catalogLoading" | "connected" | "refreshCatalog">>

const FAMILY_LABELS: Record<BackupConfigFamily, string> = {
    moderation: "Moderation",
    responses: "Custom commands and autoresponders",
    response: "Saved response",
    automod: "Automod rule",
    publishing: "Saved messages",
    draft: "Saved draft or template",
    roles: "Autorole and roles",
    panel: "Role panel",
    greetings: "Greetings",
    tickets: "Tickets",
    ticketCategory: "Ticket category",
    leveling: "Levels",
    milestones: "Birthdays and anniversaries",
    milestoneRoute: "Milestone route",
    suggestions: "Suggestions",
    cleanup: "Cleanup",
    cleanupPolicy: "Cleanup policy",
    metadata: "Logs",
    events: "Events",
    event: "Event",
    schedules: "Scheduled messages",
    schedule: "Schedule",
    general: "General settings",
    analytics: "Statistics",
    voiceGenerator: "Voice generator",
    lfg: "Looking for group",
    rolepicker: "Role picker",
    access: "Member access lists",
    temproles: "Temporary roles",
    onboarding: "Newcomer checklist",
    sticky: "Sticky message",
    commandRule: "Command rule",
    alerts: "Alerts",
    lockdown: "Lockdown",
    antinuke: "Anti-nuke",
    helpdesk: "Help desk",
    helpdeskAnswer: "Saved help desk answer",
    showcase: "Showcases",
    profile: "Profiles",
    youtube: "YouTube alerts",
    twitch: "Twitch alerts",
    counters: "Counters",
    counter: "Counter channel",
    boards: "Boards",
    board: "Board",
    feeds: "Social feeds and free games",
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

const DISPOSITIONS: Record<TemplatePreviewDisposition, { kind: ChangeKind; count: string }> = {
    create: { kind: "create", count: "added" },
    update: { kind: "update", count: "changed" },
    blocked: { kind: "blocked", count: "left out" },
    unchanged: { kind: "same", count: "the same already" },
    skipped: { kind: "same", count: "skipped" },
}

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
        return { ok: false, error: "This is not a settings file from NeonFlux" }
    const record = raw as Record<string, unknown>
    if (record.format !== SETTINGS_TEMPLATE_FORMAT)
        return { ok: false, error: "This is not a settings file from NeonFlux" }
    if (record.version !== SETTINGS_TEMPLATE_VERSION)
        return {
            ok: false,
            error: "This settings file comes from another version of NeonFlux. Save it again on the other server",
        }
    const path = issuePath(SettingsTemplateFile, raw)
    if (path !== undefined) {
        return {
            ok: false,
            error:
                path.length > 0
                    ? `This settings file is damaged at ${path.map(String).join(".")}`
                    : "This settings file holds a role, channel or setting twice",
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
    const [previewStale, setPreviewStale] = useState("")

    const [ownerConfirmed, setOwnerConfirmed] = useState(false)
    const [applying, setApplying] = useState(false)
    const [applyError, setApplyError] = useState<string | null>(null)
    const [applyResult, setApplyResult] = useState<TemplateApplyResult | null>(null)

    const exportSummaryPresence = useAnimatedMount(Boolean(exportSummary), 240)
    const lastExportSummaryRef = useRef(exportSummary)
    if (exportSummary) lastExportSummaryRef.current = exportSummary
    else if (!exportSummaryPresence.mounted) lastExportSummaryRef.current = null

    const templateMappingPresence = useAnimatedMount(Boolean(template), 240)
    const lastTemplateRef = useRef<SettingsTemplateFile | null>(null)
    if (template) lastTemplateRef.current = template
    else if (!templateMappingPresence.mounted) lastTemplateRef.current = null

    const previewStalePresence = useAnimatedMount(Boolean(previewStale), 240)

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

    const invalidatePreview = (reason = "What to copy changed") => {
        previewSeqRef.current++
        if (previewResult || previewStale) setPreviewStale(reason)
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
            if (mountedRef.current) setExportError(requestError(error, "The settings could not be saved as a file"))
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
            setImportError("The file is larger than 1.5 MB, so it is no settings file from NeonFlux")
            return
        }
        setImporting(true)
        try {
            const text = await readFileText(file)
            if (!mountedRef.current || fileSeqRef.current !== fileSeq) return
            if (new TextEncoder().encode(text).byteLength > TEMPLATE_MAX_BYTES) {
                setImportError("The file is larger than 1.5 MB, so it is no settings file from NeonFlux")
                return
            }
            let parsed: unknown
            try {
                parsed = JSON.parse(text)
            } catch {
                setImportError("This is not a settings file from NeonFlux")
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
            setPreviewStale("")
            setOwnerConfirmed(false)
            setApplyResult(null)
            setApplyError(null)
        } catch {
            if (mountedRef.current && fileSeqRef.current === fileSeq)
                setImportError("The file could not be read. Choose it again")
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
            setIdMapError("The list of IDs is larger than 1.5 MB")
            return
        }
        try {
            const text = await readFileText(file)
            if (!mountedRef.current || fileSeqRef.current !== fileSeq) return
            if (new TextEncoder().encode(text).byteLength > TEMPLATE_MAX_BYTES) {
                setIdMapError("The list of IDs is larger than 1.5 MB")
                return
            }
            let parsed: unknown
            try {
                parsed = JSON.parse(text)
            } catch {
                setIdMapError("The list of IDs is not valid JSON")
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
                setIdMapError(error instanceof Error ? error.message : "The list of IDs does not fit this file")
                return
            }
            const nextMatch = matchTemplateCatalog(template, targetCatalog, parsedMap)
            editedMappingsRef.current = true
            matchedCatalogRef.current = catalog
            setIdMap(parsedMap)
            setMatchResult(nextMatch)
            setRoleMappings({ ...nextMatch.suggestedMapping.roles })
            setChannelMappings({ ...nextMatch.suggestedMapping.channels })
            setIdMapStatus(
                parsedMap.inverted ? "The list of IDs is loaded, read backwards" : "The list of IDs is loaded",
            )
            invalidatePreview("The list of IDs replaced the matches")
        } catch {
            if (mountedRef.current && fileSeqRef.current === fileSeq)
                setIdMapError("The list of IDs could not be read. Choose it again")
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
        invalidatePreview("A role changed")
    }

    const handleChannelMappingChange = (sourceId: string, targetId: string) => {
        editedMappingsRef.current = true
        setChannelMappings((current) => {
            const next = { ...current }
            if (targetId) next[sourceId] = targetId
            else delete next[sourceId]
            return next
        })
        invalidatePreview("A channel changed")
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
        setPreviewStale("")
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
                setPreviewError(requestError(error, "The changes could not be compared"))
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
            if (mountedRef.current) setApplyError(requestError(error, "The settings could not be copied"))
        } finally {
            applyingRef.current = false
            if (mountedRef.current) setApplying(false)
        }
    }

    const shownExportSummary = exportSummary ?? lastExportSummaryRef.current
    const shownTemplate = template ?? lastTemplateRef.current
    const shownPreviewResult = previewResult ?? lastPreviewResultRef.current
    const shownApplyResult = applyResult ?? lastApplyResultRef.current

    const references = [
        ...(shownTemplate?.roles ?? []).map((ref) => ({
            kind: "role" as const,
            ref,
            target: roleMappings[ref.id] ?? "",
        })),
        ...(shownTemplate?.channels ?? []).map((ref) => ({
            kind: "channel" as const,
            ref,
            target: channelMappings[ref.id] ?? "",
        })),
    ]
    const open = references.some((item) => !item.target)
    const applicableCount = shownPreviewResult
        ? shownPreviewResult.summary.create + shownPreviewResult.summary.update
        : 0
    const step = shownApplyResult ? 3 : shownPreviewResult ? 2 : 1
    // Rows keep their place while a person matches them, so a chosen one does not jump away under the pointer
    const matchedByName = new Set([
        ...(matchResult?.roles ?? []).flatMap((entry) =>
            matchResult?.suggestedMapping.roles[entry.sourceId] ? ["role" + entry.sourceId] : [],
        ),
        ...(matchResult?.channels ?? []).flatMap((entry) =>
            matchResult?.suggestedMapping.channels[entry.sourceId] ? ["channel" + entry.sourceId] : [],
        ),
    ])
    const busy = previewing || applying
    const reference = ({ kind, ref, target }: (typeof references)[number]) => {
        const match = (kind === "role" ? roleMatchById : channelMatchById).get(ref.id)
        const displayName = kind === "role" ? formatRoleName(ref.name) : ref.type === 4 ? ref.name : "#" + ref.name
        const change = kind === "role" ? handleRoleMappingChange : handleChannelMappingChange
        return (
            <li key={kind + ref.id} className="match">
                <span className="match-name">
                    <strong>{displayName}</strong>
                    {kind === "channel" &&
                        ref.type !== 0 &&
                        ref.type !== 4 &&
                        ` ${channelTypeLabel(ref.type).toLowerCase()}`}
                    {kind === "channel" && ref.parentName && ` in ${ref.parentName}`}
                    {!target &&
                        match?.status === "ambiguous" &&
                        `, ${plural(match.candidates.length, "place has", "places have")} this name`}
                </span>
                <select
                    aria-label={`${displayName} here`}
                    value={target}
                    disabled={busy}
                    onChange={(event) => change(ref.id, event.target.value)}
                >
                    <option value="">Leave it out</option>
                    {kind === "role"
                        ? (catalog?.roles ?? []).map((role) => (
                              <option key={role.id} value={role.id}>
                                  {formatRoleName(role.name)}
                              </option>
                          ))
                        : compatibleTargetChannels(ref.type, catalog?.channels ?? [], target || undefined).map(
                              (channel) => (
                                  <option key={channel.id} value={channel.id}>
                                      {formatChannelOption(channel, categoriesById)}
                                  </option>
                              ),
                          )}
                </select>
            </li>
        )
    }
    const wasMatched = (item: (typeof references)[number]) => matchedByName.has(item.kind + item.ref.id)
    const collapse = (presence: ReturnType<typeof useAnimatedMount>, children: ReactNode) =>
        presence.mounted && (
            <div
                className="disclosure-collapse"
                data-state={presence.state}
                aria-hidden={presence.isClosing || undefined}
                inert={presence.isClosing ? true : undefined}
                onTransitionEnd={presence.onTransitionEnd}
            >
                <div className="disclosure-collapse-inner">{children}</div>
            </div>
        )

    return (
        <div className="role-section">
            {template && (
                <ol className="steps" aria-label="Steps">
                    {["Choose", "Match", "Compare", "Copy"].map((name, index) => (
                        <li key={name} aria-current={index === step ? "step" : undefined}>
                            {name}
                        </li>
                    ))}
                </ol>
            )}
            <div className="backup-start">
                {!template && (
                    <section className="panel sheet-stack" aria-labelledby="templates-export-title">
                        <h2 id="templates-export-title">From this server</h2>
                        {exportError && (
                            <p className="notice error" role="alert">
                                {exportError}
                            </p>
                        )}
                        {collapse(
                            exportSummaryPresence,
                            shownExportSummary && (
                                <div className="notice auto-merge-note" role="status">
                                    <p>
                                        Saved <strong>{shownExportSummary.filename}</strong> with{" "}
                                        {plural(shownExportSummary.items, "setting")},{" "}
                                        {plural(shownExportSummary.roles, "role")} and{" "}
                                        {plural(shownExportSummary.channels, "channel")}
                                    </p>
                                    {shownExportSummary.stripped.length > 0 && (
                                        <details>
                                            <summary>
                                                {plural(shownExportSummary.stripped.length, "personal value")} left out
                                            </summary>
                                            <p>{shownExportSummary.stripped.join(", ")}</p>
                                        </details>
                                    )}
                                </div>
                            ),
                        )}
                        <button
                            type="button"
                            className="button"
                            data-saving={exporting ? "true" : undefined}
                            disabled={exporting || applying || !connected}
                            onClick={() => void handleExport()}
                        >
                            {exporting ? "Saving…" : "Save a settings file"}
                        </button>
                    </section>
                )}
                <section className="panel sheet-stack" aria-labelledby="templates-import-title">
                    <h2 id="templates-import-title">
                        {shownTemplate
                            ? `${shownTemplate.sourceServerName ?? shownTemplate.sourceServerId}, ${new Date(shownTemplate.exportedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}`
                            : "To this server"}
                    </h2>
                    <label className={template ? "file-button secondary" : "file-button"}>
                        <span>
                            {importing ? "Reading…" : template ? "Choose another file" : "Choose a settings file"}
                        </span>
                        <input
                            type="file"
                            accept=".json,application/json"
                            disabled={importing || busy}
                            onChange={(event) => void handleTemplateFile(event)}
                        />
                    </label>
                    {importError && (
                        <p className="notice error" role="alert">
                            {importError}
                        </p>
                    )}
                </section>
            </div>

            {collapse(
                templateMappingPresence,
                shownTemplate && (
                    <section className="panel sheet-stack" aria-labelledby="templates-match-title">
                        <h2 id="templates-match-title">
                            {open ? "What are these called here?" : "Every role and channel has its match"}
                        </h2>
                        {catalogLoading && !catalog && (
                            <p className="muted" role="status">
                                Loading this server's roles and channels…
                            </p>
                        )}
                        {references.some((item) => !wasMatched(item)) && (
                            <ul className="matches" aria-label="Without a match by name">
                                {references.filter((item) => !wasMatched(item)).map(reference)}
                            </ul>
                        )}
                        {references.some(wasMatched) && (
                            <details>
                                <summary>
                                    {plural(references.filter(wasMatched).length, "match", "matches")} by name
                                </summary>
                                <ul className="matches" aria-label="Matched by name">
                                    {references.filter(wasMatched).map(reference)}
                                </ul>
                            </details>
                        )}
                        {templateFamilies.length > 0 && (
                            <details>
                                <summary>
                                    {selectedFamilies.length === templateFamilies.length
                                        ? "Copy only some of it"
                                        : `Copies ${selectedFamilies.length} of ${templateFamilies.length} features`}
                                </summary>
                                <div className="fold-parts">
                                    <div className="copy-parts" role="group" aria-label="What to copy">
                                        {templateFamilies.map((family) => {
                                            const count = familyCounts.get(family) ?? 0
                                            return (
                                                <label key={family}>
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedFamilySet.has(family)}
                                                        disabled={busy}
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
                                    <div className="actions">
                                        <button
                                            type="button"
                                            className="secondary"
                                            disabled={busy || selectedFamilies.length === templateFamilies.length}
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
                                            disabled={busy || selectedFamilies.length === 0}
                                            onClick={() => {
                                                setSelectedFamilies([])
                                                invalidatePreview()
                                            }}
                                        >
                                            Select none
                                        </button>
                                    </div>
                                </div>
                            </details>
                        )}
                        {template && (
                            <details open={Boolean(idMapError || idMapStatus) || undefined}>
                                <summary>Match with the ID list of a cloned server</summary>
                                <div className="fold-parts">
                                    <label className="file-button secondary">
                                        <span>Choose a list of IDs</span>
                                        <input
                                            type="file"
                                            accept=".json,application/json"
                                            disabled={importing || busy}
                                            onChange={(event) => void handleIdMapFile(event)}
                                        />
                                    </label>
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
                                </div>
                            </details>
                        )}
                        {collapse(
                            previewStalePresence,
                            <p className="notice" role="status">
                                {previewStale}. See what changes once more before copying
                            </p>,
                        )}
                        {previewError && (
                            <p className="notice error" role="alert">
                                {previewError}
                            </p>
                        )}
                        <div className="actions">
                            <button
                                type="button"
                                className={shownPreviewResult ? "secondary" : "button"}
                                data-saving={previewing ? "true" : undefined}
                                disabled={!connected || busy || selectedFamilies.length === 0}
                                onClick={() => void handlePreview()}
                            >
                                {previewing ? "Comparing…" : shownPreviewResult ? "Compare again" : "See what changes"}
                            </button>
                            {selectedFamilies.length === 0 && (
                                <span className="muted">Select at least one feature to copy</span>
                            )}
                        </div>
                    </section>
                ),
            )}

            {collapse(
                previewResultPresence,
                shownPreviewResult && (
                    <section className="panel sheet-stack" aria-labelledby="templates-preview-title">
                        <h2 id="templates-preview-title">This is what would change</h2>
                        <ul className="tally" aria-label="Changes by kind">
                            {(Object.keys(DISPOSITIONS) as TemplatePreviewDisposition[]).map(
                                (kind) =>
                                    shownPreviewResult.summary[kind] > 0 && (
                                        <li key={kind}>
                                            <strong>{shownPreviewResult.summary[kind]}</strong>{" "}
                                            {DISPOSITIONS[kind].count}
                                        </li>
                                    ),
                            )}
                        </ul>
                        {shownPreviewResult.warnings.length > 0 && (
                            <ul className="warnings" role="status" aria-label="Good to know first">
                                {shownPreviewResult.warnings.map((warning, index) => (
                                    <li key={`${index}:${warning}`}>{mentionText(warning, catalog)}</li>
                                ))}
                            </ul>
                        )}
                        {shownPreviewResult.items.length > 0 && (
                            <ol className="change-rows">
                                {shownPreviewResult.items.map((item) => (
                                    <ChangeRow
                                        key={`${item.family}:${item.sourceId}:${item.targetId}`}
                                        kind={DISPOSITIONS[item.disposition].kind}
                                        {...(item.disposition === "update" && item.changes?.length
                                            ? { word: plural(item.changes.length, "change") }
                                            : item.disposition === "skipped"
                                              ? { word: "Is skipped" }
                                              : {})}
                                        title={formatPreviewItemTitle(item, catalog)}
                                        notes={[item.reason, item.warning].map(
                                            (note) => note && mentionText(note, catalog),
                                        )}
                                    >
                                        {item.changes && item.changes.length > 0 && (
                                            <FieldChanges fields={item.changes} names={catalog} />
                                        )}
                                    </ChangeRow>
                                ))}
                            </ol>
                        )}
                        {!shownPreviewResult.canApply ? (
                            <p className="notice" role="status">
                                Only the server owner can copy settings here
                            </p>
                        ) : applicableCount === 0 ? (
                            <p className="muted">Nothing would change</p>
                        ) : (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={ownerConfirmed}
                                    disabled={busy || !connected}
                                    onChange={(event) => setOwnerConfirmed(event.target.checked)}
                                />
                                Replace the settings of this server
                            </label>
                        )}
                        <button
                            type="button"
                            className="button"
                            data-saving={applying ? "true" : undefined}
                            disabled={
                                !shownPreviewResult.canApply ||
                                applicableCount === 0 ||
                                !ownerConfirmed ||
                                busy ||
                                exporting ||
                                !connected
                            }
                            onClick={() => void handleApply()}
                        >
                            {applying ? "Copying…" : `Copy ${plural(applicableCount, "setting")}`}
                        </button>
                    </section>
                ),
            )}
            {applyError && (
                <p className="notice error" role="alert">
                    {applyError}
                </p>
            )}
            {collapse(
                applyResultPresence,
                shownApplyResult && (
                    <section className="panel sheet-stack" role="status" aria-label="Copied">
                        <h2>Copied {plural(shownApplyResult.applied, "setting")}</h2>
                        <ul className="tally" aria-label="Results">
                            {(
                                [
                                    [shownApplyResult.created, "added"],
                                    [shownApplyResult.updated, "changed"],
                                    [shownApplyResult.blocked, "left out"],
                                    [shownApplyResult.unchanged, "the same already"],
                                    [shownApplyResult.skipped, "skipped"],
                                ] as const
                            ).map(
                                ([count, word]) =>
                                    count > 0 && (
                                        <li key={word}>
                                            <strong>{count}</strong> {word}
                                        </li>
                                    ),
                            )}
                        </ul>
                    </section>
                ),
            )}
        </div>
    )
}
