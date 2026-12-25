import type { DashboardCatalog, DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import type { CSSProperties, DragEvent } from "react"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { FluxerDragGrip, readableRoleColor } from "./fluxer-glyphs"
import { canAnimateUi, useFlipOrder } from "./neonflux-art"
import { Empty } from "./page-parts"
import { SectionSkeleton } from "./section-skeleton"
import { FormInputError } from "./settings-form"
import { roleColor } from "./welcome-parts"

export { readableRoleColor }

type Role = DashboardCatalog["roles"][number]
type RoleWithOptionalColor = Role & { color?: number | string | null | undefined }
type RoleStyle = CSSProperties & { "--fx-role-color": string }

const ROLE_ACCENTS = ["#78a8ff", "#b88cff", "#5de0b2", "#ff82c4", "#f5c25e", "#66d9ff"] as const
const SAMPLE_MEMBERS = ["Alex", "Maya", "Devon", "Sora", "Toby", "Nadia", "Kai", "Lena", "Omar", "Ivy"] as const

const display = (role: Role) => role.hoistPosition ?? role.position

/** Hoisted roles as Fluxer shows them in the member list, top first */
export function memberListOrder(catalog?: DashboardCatalog) {
    return (catalog?.roles ?? [])
        .filter((role) => role.hoist && role.id !== catalog?.serverId)
        .sort((a, b) => display(b) - display(a) || b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
}

/** Moves one hoisted role before or after a target role while preserving all other positions */
export function reorderMemberList(
    order: readonly string[],
    draggedId: string,
    targetId: string,
    edge: "before" | "after",
): string[] {
    if (draggedId === targetId || !order.includes(draggedId) || !order.includes(targetId)) return [...order]
    const rest = order.filter((id) => id !== draggedId)
    const targetIndex = rest.indexOf(targetId)
    if (targetIndex < 0) return [...order]
    const insertAt = edge === "before" ? targetIndex : targetIndex + 1
    rest.splice(insertAt, 0, draggedId)
    return rest
}

function stableIndex(id: string, modulo: number) {
    let hash = 0
    for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
    return hash % modulo
}

const accentOf = (role: RoleWithOptionalColor | undefined, id: string) =>
    roleColor(role) ?? ROLE_ACCENTS[stableIndex(id, ROLE_ACCENTS.length)]!

/** A made-up person for each group, who stays with it when it moves */
function samplePeople(order: readonly string[]) {
    return new Map([...order].sort().map((id, index) => [id, SAMPLE_MEMBERS[index % SAMPLE_MEMBERS.length]!]))
}

const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]

function MemberOrderList({
    order,
    roleOf,
    nameOf,
    disabled,
    onChange,
}: {
    order: string[]
    roleOf: (id: string) => RoleWithOptionalColor | undefined
    nameOf: (id: string) => string
    disabled: boolean
    onChange: (next: string[]) => void
}) {
    const listRef = useRef<HTMLOListElement | null>(null)
    const [movedId, setMovedId] = useState<string | null>(null)
    const [draggedId, setDraggedId] = useState<string | null>(null)
    const [dropTarget, setDropTarget] = useState<{ id: string; edge: "before" | "after" } | null>(null)
    const movedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    useFlipOrder(listRef, order.join(","))
    useEffect(
        () => () => {
            if (movedTimerRef.current !== null) clearTimeout(movedTimerRef.current)
        },
        [],
    )
    useEffect(() => {
        if (!disabled) return
        setDraggedId(null)
        setDropTarget(null)
    }, [disabled])

    const highlightMoved = (id: string) => {
        if (!canAnimateUi()) return
        if (movedTimerRef.current !== null) clearTimeout(movedTimerRef.current)
        setMovedId(id)
        movedTimerRef.current = setTimeout(() => {
            movedTimerRef.current = null
            setMovedId(null)
        }, 420)
    }

    const commitOrder = (next: string[], moved: string) => {
        if (next.every((id, index) => id === order[index])) return
        onChange(next)
        highlightMoved(moved)
    }

    const move = (index: number, step: number) => {
        const next = [...order]
        const moved = next[index]
        const swapped = next[index + step]
        if (moved === undefined || swapped === undefined) return
        next[index] = swapped
        next[index + step] = moved
        commitOrder(next, moved)
    }

    const resolveEdge = (target: HTMLElement, clientY: number, sourceId: string, targetIndex: number) => {
        const rect = target.getBoundingClientRect()
        if (rect.height > 0) return clientY < rect.top + rect.height / 2 ? "before" : "after"
        const draggedIndex = order.indexOf(sourceId)
        return draggedIndex > targetIndex ? "before" : "after"
    }

    const handleDragStart = (id: string, event: DragEvent<HTMLLIElement>) => {
        if (disabled) {
            event.preventDefault()
            return
        }
        setDraggedId(id)
        setDropTarget(null)
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move"
            event.dataTransfer.setData("text/plain", id)
        }
    }

    const handleDragOver = (id: string, index: number, event: DragEvent<HTMLLIElement>) => {
        if (disabled) return
        const sourceId = draggedId ?? event.dataTransfer?.getData("text/plain") ?? ""
        if (!sourceId || sourceId === id) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
        const edge = resolveEdge(event.currentTarget, event.clientY, sourceId, index)
        setDropTarget((current) => (current?.id === id && current.edge === edge ? current : { id, edge }))
    }

    const handleDragLeave = (id: string, event: DragEvent<HTMLLIElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDropTarget((current) => (current?.id === id ? null : current))
    }

    const handleDrop = (id: string, index: number, event: DragEvent<HTMLLIElement>) => {
        event.preventDefault()
        if (disabled) return
        const sourceId = draggedId ?? event.dataTransfer?.getData("text/plain") ?? ""
        const edge =
            dropTarget?.id === id ? dropTarget.edge : resolveEdge(event.currentTarget, event.clientY, sourceId, index)
        setDraggedId(null)
        setDropTarget(null)
        if (!sourceId || sourceId === id) return
        const next = reorderMemberList(order, sourceId, id, edge)
        commitOrder(next, sourceId)
    }

    const handleDragEnd = () => {
        setDraggedId(null)
        setDropTarget(null)
    }

    return (
        <ol ref={listRef} className="order-list">
            {order.map((id, index) => {
                const name = nameOf(id)
                const style: RoleStyle = { "--fx-role-color": accentOf(roleOf(id), id) }
                return (
                    <li
                        key={id}
                        className="order-row"
                        style={style}
                        draggable={!disabled}
                        data-flip-id={id}
                        data-disabled={disabled ? "true" : undefined}
                        data-moved={movedId === id ? "true" : undefined}
                        data-dragging={draggedId === id ? "true" : undefined}
                        data-drop-edge={dropTarget?.id === id ? dropTarget.edge : undefined}
                        onDragStart={(event) => handleDragStart(id, event)}
                        onDragOver={(event) => handleDragOver(id, index, event)}
                        onDragLeave={(event) => handleDragLeave(id, event)}
                        onDrop={(event) => handleDrop(id, index, event)}
                        onDragEnd={handleDragEnd}
                    >
                        <FluxerDragGrip size={18} className="order-grip" />
                        <strong className="order-name">{name}</strong>
                        <span className="order-moves">
                            {([-1, 1] as const).map((step) => (
                                <button
                                    key={step}
                                    type="button"
                                    className="quiet"
                                    aria-label={`Move ${name} ${step < 0 ? "up" : "down"}`}
                                    disabled={disabled || (step < 0 ? index === 0 : index === order.length - 1)}
                                    onClick={() => move(index, step)}
                                >
                                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                        <path d={step < 0 ? "M6 14l6-6 6 6" : "M6 10l6 6 6-6"} />
                                    </svg>
                                </button>
                            ))}
                        </span>
                    </li>
                )
            })}
        </ol>
    )
}

/** The member list as it stands in Fluxer, with made-up people. The groups follow the order of the list beside it */
function MemberListPreview({
    order,
    roleOf,
    nameOf,
}: {
    order: string[]
    roleOf: (id: string) => RoleWithOptionalColor | undefined
    nameOf: (id: string) => string
}) {
    const listRef = useRef<HTMLUListElement | null>(null),
        people = samplePeople(order)
    useFlipOrder(listRef, order.join(","))
    return (
        <ul ref={listRef} className="fx-memberlist" aria-hidden="true">
            {order.map((id) => {
                const person = people.get(id)!
                return (
                    <li
                        key={id}
                        className="fx-memberlist-group"
                        data-flip-id={id}
                        style={{ "--fx-role-color": accentOf(roleOf(id), id) } as RoleStyle}
                    >
                        <span className="fx-memberlist-role">{`${nameOf(id)} · 1`}</span>
                        <span className="fx-memberlist-member">
                            <span className="fx-memberlist-avatar">
                                {person.slice(0, 1)}
                                <span className="fx-memberlist-status" />
                            </span>
                            <span className="fx-memberlist-name">{person}</span>
                        </span>
                    </li>
                )
            })}
        </ul>
    )
}

const sameOrder = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id, index) => id === b[index])

function resetHierarchyOrder(roles: readonly Role[]): string[] {
    return [...roles]
        .sort((a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
        .map((role) => role.id)
}

export function MemberListSettings(
    props: ConfigSectionProps<"memberlist"> & { refreshCatalog?: (() => void) | undefined },
) {
    const { configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const order = memberListOrder(props.catalog),
        catalogOrderIds = order.map((role) => role.id),
        catalogIdSet = new Set(catalogOrderIds),
        roleOf = (id: string) =>
            props.catalog?.roles.find((role) => role.id === id) as RoleWithOptionalColor | undefined,
        nameOf = (id: string) => roleOf(id)?.name ?? `Role ${id}`
    // The order lives in Fluxer, so an applied change reloads the role list once and holds the applied order until refresh finishes
    const latestApplied = jobs.find((job) => job.state === "applied"),
        applied = latestApplied?.id,
        seen = useRef(applied),
        initialAppliedIdsRef = useRef<Set<string> | null>(null)
    if (initialAppliedIdsRef.current === null) {
        initialAppliedIdsRef.current = new Set(jobs.filter((job) => job.state === "applied").map((job) => job.id))
    }
    const clearedJobIdsRef = useRef(new Set<string>())
    const [heldOrder, setHeldOrder] = useState<{
        jobId: string
        roleIds: string[]
        baseCatalog: DashboardCatalog | undefined
    } | null>(null)
    const refreshCatalog = props.refreshCatalog
    const appliedRoleIdsFor = (job: (typeof jobs)[number]): string[] | undefined => {
        if (job.family !== "memberlist") return undefined
        const op = job.operation as DashboardConfigurationOperationMap["memberlist"]
        if (op.type === "set") {
            const ids = op.roleIds
            if (ids.length === catalogOrderIds.length && ids.every((id) => catalogIdSet.has(id))) return [...ids]
            return undefined
        }
        if (op.type === "reset") return resetHierarchyOrder(order)
        return undefined
    }
    const newlyApplied =
        latestApplied &&
        !initialAppliedIdsRef.current.has(latestApplied.id) &&
        !clearedJobIdsRef.current.has(latestApplied.id)
            ? latestApplied
            : undefined
    const candidateHeld =
        heldOrder ??
        (newlyApplied
            ? (() => {
                  const roleIds = appliedRoleIdsFor(newlyApplied)
                  return roleIds ? { jobId: newlyApplied.id, roleIds, baseCatalog: props.catalog } : null
              })()
            : null)
    const heldStillValid = Boolean(
        candidateHeld &&
        candidateHeld.roleIds.length === catalogOrderIds.length &&
        candidateHeld.roleIds.every((id) => catalogIdSet.has(id)) &&
        !sameOrder(catalogOrderIds, candidateHeld.roleIds) &&
        (props.catalog === candidateHeld.baseCatalog || props.catalogLoading),
    )
    useEffect(() => {
        if (applied && applied !== seen.current) {
            seen.current = applied
            refreshCatalog?.()
            if (latestApplied) {
                const roleIds = appliedRoleIdsFor(latestApplied)
                if (roleIds && !sameOrder(catalogOrderIds, roleIds)) {
                    setHeldOrder({ jobId: latestApplied.id, roleIds, baseCatalog: props.catalog })
                }
            }
        }
    }, [applied, latestApplied, refreshCatalog, props.catalog])
    useEffect(() => {
        if (!heldOrder) return
        if (
            sameOrder(catalogOrderIds, heldOrder.roleIds) ||
            (props.catalog !== heldOrder.baseCatalog && !props.catalogLoading) ||
            heldOrder.roleIds.length !== catalogOrderIds.length
        ) {
            clearedJobIdsRef.current.add(heldOrder.jobId)
            setHeldOrder(null)
        }
    }, [heldOrder, catalogOrderIds.join(","), props.catalog, props.catalogLoading])
    const displayedOrderIds = heldStillValid && candidateHeld ? candidateHeld.roleIds : catalogOrderIds
    const snapshot = JSON.stringify(displayedOrderIds)
    return (
        <div className="role-section own-heads">
            {props.catalogLoading && !props.catalog ? (
                <SectionSkeleton label="Loading roles…" />
            ) : !order.length ? (
                <Empty
                    title={
                        props.catalogError || !props.catalog
                            ? "The roles could not be loaded"
                            : "Show a role separately in Fluxer first"
                    }
                >
                    {!props.catalogError && props.catalog && (
                        <p>Open a role in the server settings in Fluxer and turn on its own group in the member list</p>
                    )}
                    {refreshCatalog && (
                        <button
                            type="button"
                            className="secondary"
                            onClick={refreshCatalog}
                            disabled={props.catalogLoading}
                        >
                            Load the roles again
                        </button>
                    )}
                </Empty>
            ) : (
                <ConfigForm<"memberlist">
                    {...common}
                    title="Display order"
                    description=""
                    submitLabel="Save order"
                    fieldLabels={{ order: "Order" }}
                    snapshot={{ revision, values: { order: snapshot } }}
                    operation={(values) => {
                        const roleIds = ids(values.order)
                        if (roleIds.length !== order.length)
                            throw new FormInputError("The role list changed. Refresh it and try again")
                        return { type: "set", roleIds }
                    }}
                    fields={(values, edit, disabled) => (
                        <div className="with-preview order-fields">
                            <MemberOrderList
                                order={ids(values.order)}
                                roleOf={roleOf}
                                nameOf={nameOf}
                                disabled={disabled}
                                onChange={(next) => edit("order", JSON.stringify(next))}
                            />
                            <MemberListPreview order={ids(values.order)} roleOf={roleOf} nameOf={nameOf} />
                        </div>
                    )}
                />
            )}
            <details>
                <summary>Go back to the order of the roles</summary>
                <div className="own-heads">
                    <ConfigForm<"memberlist">
                        {...common}
                        title="Reset member list order"
                        description=""
                        submitLabel="Reset order"
                        snapshot={{ revision, values: { confirm: false } }}
                        operation={() => ({ type: "reset" })}
                        fields={(values, edit, disabled) => (
                            <label className="confirm-check">
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.confirm)}
                                    disabled={disabled}
                                    onChange={(event) => edit("confirm", event.target.checked)}
                                />
                                Reset every role, also those above yours
                            </label>
                        )}
                    />
                </div>
            </details>
        </div>
    )
}
