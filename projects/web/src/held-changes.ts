import { useEffect, useRef, useState } from "react"
import type { DashboardCatalog, DashboardListedJob } from "@neonflux/backend/dashboard-contracts"

/**
 * What changes made here did to channels or roles, for as long as the page's lists do not show it yet, newest first. Without it a new name
 * would jump back to the old one until the lists were read again. made reads what an applied change did, and arrived says that the lists show
 * it or that the changed thing is gone
 */
export function useHeldChanges<T>({
    jobs,
    catalog,
    catalogLoading = false,
    made,
    arrived,
    refresh,
}: {
    jobs: readonly DashboardListedJob[]
    catalog: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    made: (job: DashboardListedJob) => T | undefined
    arrived: (value: T) => boolean
    /** Loads the lists again, once for each newly applied change */
    refresh?: (() => void) | undefined
}): T[] {
    const [held, setHeld] = useState<readonly { jobId: string; value: T; before: DashboardCatalog | undefined }[]>([])
    const applied = jobs.find((job) => job.state === "applied"),
        // The lists already show what was applied before the page opened
        seen = useRef<Set<string>>(undefined)
    seen.current ??= new Set(jobs.filter((job) => job.state === "applied").map((job) => job.id))
    const value = applied && !seen.current.has(applied.id) ? made(applied) : undefined,
        newest = applied && value !== undefined ? { jobId: applied.id, value, before: catalog } : undefined
    useEffect(() => {
        if (!applied || seen.current!.has(applied.id)) return
        seen.current!.add(applied.id)
        refresh?.()
        if (newest) setHeld((current) => [newest, ...current])
    }, [applied?.id])
    const waits = (item: (typeof held)[number]) => !arrived(item.value) && (catalog === item.before || catalogLoading)
    useEffect(() => {
        if (!held.every(waits)) setHeld(held.filter(waits))
    })
    return (newest ? [newest, ...held] : held).filter(waits).map((item) => item.value)
}
