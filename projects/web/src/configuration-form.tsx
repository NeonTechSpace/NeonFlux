import { useRef } from "react"
import type {
    DashboardCatalog,
    DashboardConfigurationCollection,
    DashboardRolesView,
    DashboardConfigurationDataMap,
    DashboardConfigurationCursors,
    DashboardConfigurationFamily,
    DashboardConfigurationOperationMap,
    DashboardConfigurationQueueResult,
    DashboardConfigurationSnapshot,
    DashboardTemplatesView,
} from "@neonflux/backend/dashboard-contracts"
import type { SectionId } from "./dashboard-sections"
import { ConfigurationFreshContext, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormSaveResult, FormValues, SettingsFormProps } from "./settings-form"

export { ConfigurationFreshContext }

/** A saved draft or template as template pickers list it */
export type TemplateOption = DashboardTemplatesView["templates"][number]
export type ConfigurationQueue<F extends DashboardConfigurationFamily> = (
    operation: DashboardConfigurationOperationMap[F],
    expectedConfigRevision: number,
    requestId: string,
    expectedBase?: Record<string, unknown>,
    expectedFieldRevs?: Record<string, number>,
) => Promise<DashboardConfigurationQueueResult>
export type GreetingTask = {
    route: "welcome" | "dm" | "goodbye"
    source?: TemplateOption
}
export interface ConfigSectionProps<F extends DashboardConfigurationFamily> {
    remote: Extract<DashboardConfigurationSnapshot, { family: F }>
    queue: ConfigurationQueue<F>
    connected: boolean
    catalog?: DashboardCatalog | undefined
    userId?: string | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
    defaultOwnerId?: string | undefined
    loadPage?: ((collection: DashboardConfigurationCollection, cursor?: string) => void) | undefined
    loadingPage?: boolean | undefined
    templates?: TemplateOption[] | undefined
    templatesLoading?: boolean | undefined
    templatesError?: boolean | undefined
    loadTemplatesPage?: (() => void) | undefined
    templatesHasMore?: boolean | undefined
    removedDefinitions?: string[] | undefined
    prefix?: string | undefined
    greetingTask?: GreetingTask | undefined
    openGreetingTask?: ((section: "publishing" | "greetings", task: GreetingTask) => void) | undefined
    previewConnection?: { client: import("convex/react").ConvexReactClient; sessionToken: string } | undefined
    checklist?:
        | {
              roles?: DashboardRolesView["roles"] | undefined
              menus?: DashboardConfigurationDataMap["rolepicker"]["settings"] | undefined
              routes?: DashboardConfigurationDataMap["greetings"]["settings"]["routes"] | undefined
              error: boolean
          }
        | undefined
    openSection?: ((section: SectionId) => void) | undefined
}
/** The props shared by the forms of one list row, and whether the row is gone from the loaded pages while a draft keeps it */
export function rowCard<P extends { connected: boolean }>(common: P, removed: string[] | undefined, row: string) {
    const missing = removed?.includes(row)
    return { missing, card: { ...common, row, connected: common.connected && !missing } }
}
/** The rows still saved, for list limits and duplicate checks, without those kept only for their unsaved drafts */
export const savedRows = <T,>(rows: readonly T[], removed: string[] | undefined, row: (value: T) => string) =>
    removed?.length ? rows.filter((value) => !removed.includes(row(value))) : rows
type QueuedFormProps<O> = Omit<SettingsFormProps, "save"> & {
    queue: (
        operation: O,
        expectedConfigRevision: number,
        requestId: string,
        expectedBase?: Record<string, unknown>,
        expectedFieldRevs?: Record<string, number>,
    ) => Promise<DashboardConfigurationQueueResult>
    operation: (values: FormValues, meta: FormSaveMeta) => O
    expectedBase?: (meta: FormSaveMeta, operation: O) => Record<string, unknown> | undefined
}
type ConfigFormProps<F extends DashboardConfigurationFamily> = QueuedFormProps<DashboardConfigurationOperationMap[F]>
/** A settings form that queues or directly commits one operation, retrying with the same request ID until its input changes */
export function QueuedForm<O>({ queue, operation, expectedBase, ...props }: QueuedFormProps<O>) {
    const request = useRef<{ key: string; id: string } | undefined>(undefined)
    async function save(values: FormValues, expectedRevision: number, meta: FormSaveMeta): Promise<FormSaveResult> {
        const next = operation(values, meta),
            base = expectedBase?.(meta, next),
            key = JSON.stringify({ next, expectedRevision })
        let fieldRevs: Record<string, number> | undefined
        if (base && props.snapshot.fieldMeta) {
            const picked: Record<string, number> = {}
            for (const fieldKey of Object.keys(base)) {
                const rev = meta.baseFieldRevs[fieldKey]
                if (rev !== undefined && props.snapshot.fieldMeta[fieldKey] !== undefined) picked[fieldKey] = rev
            }
            if (Object.keys(picked).length) fieldRevs = picked
        }
        if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
        const result = await queue(next, expectedRevision, request.current.id, base, fieldRevs)
        request.current = undefined
        if (result.conflict)
            return {
                saved: false,
                conflict: true,
                revision: result.revision,
                ...(result.conflicts ? { conflicts: result.conflicts } : {}),
            }
        if (result.applied) return { saved: true, revision: result.revision }
        if (!result.queued || !result.jobId) throw new Error("Change was not queued")
        return { queued: true, jobId: result.jobId, revision: result.revision }
    }
    return <SettingsForm {...props} save={save} resetAfterApplied />
}
export function ConfigForm<F extends DashboardConfigurationFamily>(props: ConfigFormProps<F>) {
    return <QueuedForm<DashboardConfigurationOperationMap[F]> {...props} />
}
export function ConfigurationPages({
    nextCursors,
    loadPage,
    loading = false,
}: {
    nextCursors?: DashboardConfigurationCursors | undefined
    loadPage?: ConfigSectionProps<DashboardConfigurationFamily>["loadPage"]
    loading?: boolean | undefined
}) {
    if (!nextCursors || !loadPage) return null
    return (
        <div className="actions">
            {Object.entries(nextCursors).map(([collection, cursor]) => (
                <button
                    key={collection}
                    type="button"
                    className="secondary"
                    disabled={loading}
                    onClick={() => loadPage(collection as DashboardConfigurationCollection, cursor)}
                >
                    Load more {collection}
                </button>
            ))}
        </div>
    )
}
