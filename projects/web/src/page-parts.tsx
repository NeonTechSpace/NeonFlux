import { useState } from "react"
import type { ReactNode } from "react"
import type { DashboardOverviewState } from "@neonflux/backend/dashboard-contracts"
import { StateMark } from "./area-page"
import { hasDraft, hasRowDraft, useDraftScope } from "./drafts"
import { DisclosureCollapse } from "./neonflux-art"

/** The things a person made in a feature, such as commands or categories */
export function Items({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="items" role="group" aria-label={label}>
            {children}
        </div>
    )
}

/** One of them: Its name, a short line about it and whether it runs. Its forms mount only while it is open, so a closed one costs
 *  nothing. It starts open when one of its forms holds a stored draft */
export function Item({
    name,
    about,
    state,
    mark,
    row,
    children,
}: {
    name: ReactNode
    about?: ReactNode
    state?: DashboardOverviewState | undefined
    /** Words of its own in place of state, such as Running or Cancelled */
    mark?: ReactNode
    row: string
    children: () => ReactNode
}) {
    const scope = useDraftScope()
    const [open, setOpen] = useState(() => hasRowDraft(scope, row))
    return (
        <details className="item" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>
                <span className="item-text">
                    {name}
                    {about && <small>{about}</small>}
                </span>
                {mark ?? <StateMark state={state} />}
            </summary>
            <DisclosureCollapse open={open}>{children()}</DisclosureCollapse>
        </details>
    )
}

/** The button that adds a new thing. It opens the form in place, and starts open while the list is empty or a draft waits in it */
export function NewItem({
    label,
    open: initiallyOpen = false,
    draftKey,
    children,
}: {
    label: string
    open?: boolean
    /** The draftKey, or else the title, of the form inside */
    draftKey: string
    children: ReactNode
}) {
    const scope = useDraftScope()
    const [open, setOpen] = useState(() => initiallyOpen || hasDraft(scope, draftKey))
    return (
        <details className="new-item" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>{label}</summary>
            <div>{children}</div>
        </details>
    )
}

/** Shown instead of a list with nothing in it */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <div className="empty">
            <strong>{title}</strong>
            {children}
        </div>
    )
}
