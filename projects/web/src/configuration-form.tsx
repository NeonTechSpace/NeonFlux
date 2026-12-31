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
    /** How the bot's replies look, which previews of its messages follow */
    replyStyle?: "embed" | "text" | undefined
    /** Whether the bot serves several servers, so its direct messages name this one */
    multi?: boolean | undefined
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
/** An operation that also sends along settings the form does not change takes data and builds on now, which is the section's settings
 *  as they are when it goes out. One that takes them from anywhere else is sent as built on what the page last showed */
type QueuedFormProps<O, D = undefined> = Omit<SettingsFormProps, "save" | "carries"> & {
    data?: D | undefined
    queue: (
        operation: O,
        expectedConfigRevision: number,
        requestId: string,
        expectedBase?: Record<string, unknown>,
        expectedFieldRevs?: Record<string, number>,
    ) => Promise<DashboardConfigurationQueueResult>
    operation: (values: FormValues, meta: FormSaveMeta, now: D) => O
    expectedBase?: ((meta: FormSaveMeta, operation: O, now: D) => Record<string, unknown> | undefined) | undefined
}
type ConfigFormProps<F extends DashboardConfigurationFamily> = QueuedFormProps<
    DashboardConfigurationOperationMap[F],
    DashboardConfigurationDataMap[F]
>
/** A settings form that queues or directly commits one operation, retrying with the same request ID until its input changes */
export function QueuedForm<O, D = undefined>({
    queue,
    operation,
    expectedBase,
    data,
    ...props
}: QueuedFormProps<O, D>) {
    const request = useRef<{ key: string; id: string } | undefined>(undefined)
    async function save(values: FormValues, expectedRevision: number, meta: FormSaveMeta): Promise<FormSaveResult> {
        const now = (data === undefined ? undefined : (meta.now ?? data)) as D,
            next = operation(values, meta, now),
            base = expectedBase?.(meta, next, now),
            key = JSON.stringify({ next, expectedRevision })
        let fieldRevs: Record<string, number> | undefined
        if (base) {
            const picked: Record<string, number> = {}
            for (const fieldKey of Object.keys(base)) {
                const rev = meta.baseFieldRevs[fieldKey]
                // A newer one than the save names comes from an earlier save of this form
                if (rev !== undefined && (props.snapshot.fieldMeta?.[fieldKey] !== undefined || rev > expectedRevision))
                    picked[fieldKey] = rev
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
    return <SettingsForm {...props} save={save} carries={data !== undefined} resetAfterApplied />
}
export function ConfigForm<F extends DashboardConfigurationFamily>(props: ConfigFormProps<F>) {
    return <QueuedForm<DashboardConfigurationOperationMap[F], DashboardConfigurationDataMap[F]> {...props} />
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
