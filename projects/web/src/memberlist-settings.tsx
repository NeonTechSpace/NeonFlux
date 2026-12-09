import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import type { CSSProperties, DragEvent } from "react"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { FluxerDragGrip } from "./fluxer-glyphs"
import { canAnimateUi, useFlipOrder } from "./neonflux-art"
import { SectionSkeleton } from "./section-skeleton"
import { FormInputError } from "./settings-form"

type Role = DashboardCatalog["roles"][number]
type RoleWithOptionalColor = Role & { color?: number | string | null | undefined }
type RoleStyle = CSSProperties & { "--fx-role-color": string }

const ROLE_ACCENTS = ["#78a8ff", "#b88cff", "#5de0b2", "#ff82c4", "#f5c25e", "#66d9ff"] as const
const SAMPLE_MEMBERS = ["Alex", "Maya", "Devon", "Sora", "Toby", "Nadia"] as const
const MIN_ROLE_LUMINANCE = 0.22
const LIGHT_MIX_TARGET = [238, 242, 255] as const

const display = (role: Role) => role.hoistPosition ?? role.position

function srgbToLinear(channel: number): number {
    const normalized = channel / 255
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(r: number, g: number, b: number): number {
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

function mixChannel(base: number, target: number, ratio: number): number {
    return Math.round(base + (target - base) * ratio)
}

/** Lifts very dark role colors toward light indigo-white so labels and avatars stay readable on dark surfaces */
export function readableRoleColor(hex: string): string {
    const trimmed = hex.trim()
    if (!/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
    const r = Number.parseInt(trimmed.slice(1, 3), 16)
    const g = Number.parseInt(trimmed.slice(3, 5), 16)
    const b = Number.parseInt(trimmed.slice(5, 7), 16)
    if (relativeLuminance(r, g, b) >= MIN_ROLE_LUMINANCE) return trimmed.toLowerCase()
    let lo = 0
    let hi = 1
    for (let step = 0; step < 12; step += 1) {
        const mid = (lo + hi) / 2
        const mr = mixChannel(r, LIGHT_MIX_TARGET[0], mid)
        const mg = mixChannel(g, LIGHT_MIX_TARGET[1], mid)
        const mb = mixChannel(b, LIGHT_MIX_TARGET[2], mid)
        if (relativeLuminance(mr, mg, mb) >= MIN_ROLE_LUMINANCE) hi = mid
        else lo = mid
    }
    const nr = mixChannel(r, LIGHT_MIX_TARGET[0], hi)
    const ng = mixChannel(g, LIGHT_MIX_TARGET[1], hi)
    const nb = mixChannel(b, LIGHT_MIX_TARGET[2], hi)
    return `#${[nr, ng, nb].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
}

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

function roleAccentColor(role: RoleWithOptionalColor | undefined, id: string): string {
    const raw = role?.color
    if (typeof raw === "number" && Number.isInteger(raw) && raw > 0 && raw <= 0xffffff)
        return readableRoleColor(`#${raw.toString(16).padStart(6, "0")}`)
    if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw.trim())) return readableRoleColor(raw.trim())
    return ROLE_ACCENTS[stableIndex(id, ROLE_ACCENTS.length)] ?? ROLE_ACCENTS[0]
}

function sampleMemberName(id: string): string {
    return SAMPLE_MEMBERS[stableIndex(id, SAMPLE_MEMBERS.length)] ?? SAMPLE_MEMBERS[0]
}

function roleMonogram(name: string): string {
    const match = /[a-z0-9]/i.exec(name)
    return (match?.[0] ?? name.trim()[0] ?? "M").toUpperCase()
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
        <div className="fx-memberlist">
            <div className="fx-memberlist-chrome">
                <span className="fx-memberlist-chrome-title">Member list preview</span>
                <span className="fx-memberlist-chrome-hint">Drag groups or use buttons</span>
            </div>
            <ol ref={listRef} className="fx-memberlist-list">
                {order.map((id, index) => {
                    const name = nameOf(id)
                    const color = roleAccentColor(roleOf(id), id)
                    const style: RoleStyle = { "--fx-role-color": color }
                    const memberName = sampleMemberName(id)
                    return (
                        <li
                            key={id}
                            className="fx-memberlist-group"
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
                            <div className="fx-memberlist-header">
                                <FluxerDragGrip size={14} className="fx-memberlist-grip" />
                                <span className="fx-memberlist-rank">{index + 1}</span>
                                <span className="fx-memberlist-role-heading">
                                    <span className="fx-memberlist-role-dot" aria-hidden="true" />
                                    <strong className="fx-memberlist-role-name">{name}</strong>
                                    <span className="fx-memberlist-count" aria-hidden="true">
                                        - 1
                                    </span>
                                </span>
                                <div className="fx-memberlist-actions">
                                    <button
                                        type="button"
                                        className="secondary fx-memberlist-btn"
                                        aria-label={`Move ${name} up`}
                                        disabled={disabled || index === 0}
                                        onClick={() => move(index, -1)}
                                    >
                                        Up
                                    </button>
                                    <button
                                        type="button"
                                        className="secondary fx-memberlist-btn"
                                        aria-label={`Move ${name} down`}
                                        disabled={disabled || index === order.length - 1}
                                        onClick={() => move(index, 1)}
                                    >
                                        Down
                                    </button>
                                </div>
                            </div>
                            <div className="fx-memberlist-member" aria-hidden="true">
                                <span className="fx-memberlist-avatar">
                                    {roleMonogram(name)}
                                    <span className="fx-memberlist-status" />
                                </span>
                                <span className="fx-memberlist-member-meta">
                                    <span className="fx-memberlist-member-name">{memberName}</span>
                                    <span className="fx-memberlist-member-sub">Online</span>
                                </span>
                            </div>
                        </li>
                    )
                })}
            </ol>
        </div>
    )
}

export function MemberListSettings(
    props: ConfigSectionProps<"memberlist"> & { refreshCatalog?: (() => void) | undefined },
) {
    const { configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const order = memberListOrder(props.catalog),
        roleOf = (id: string) =>
            props.catalog?.roles.find((role) => role.id === id) as RoleWithOptionalColor | undefined,
        nameOf = (id: string) => roleOf(id)?.name ?? `Role ${id}`
    // The order lives in Fluxer, so an applied change reloads the role list once to show it
    const applied = jobs.find((job) => job.state === "applied")?.id,
        seen = useRef(applied),
        refreshCatalog = props.refreshCatalog
    useEffect(() => {
        if (applied && applied !== seen.current) {
            seen.current = applied
            refreshCatalog?.()
        }
    }, [applied, refreshCatalog])
    const snapshot = JSON.stringify(order.map((role) => role.id))
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Member list order</h2>
                <p className="muted">
                    The order of the role groups in the member list, separate from the role hierarchy and its
                    permissions. Only roles set to show separately appear here. The chat command !memberlist changes the
                    same settings
                </p>
            </section>
            {props.catalogLoading && !props.catalog ? (
                <SectionSkeleton variant="form" label="Loading roles…" />
            ) : !order.length ? (
                <section className="panel">
                    <p className="muted">
                        No role is shown separately in the member list. Turn on that role setting in Fluxer, then
                        refresh the role list
                    </p>
                </section>
            ) : (
                <ConfigForm<"memberlist">
                    {...common}
                    title="Display order"
                    description="Drag role groups or move them up and down, top first. NeonFlux moves only roles below its own top role and yours, and fits the others around roles above them"
                    submitLabel="Save order"
                    snapshot={{ revision, values: { order: snapshot } }}
                    operation={(values) => {
                        const roleIds = ids(values.order)
                        if (roleIds.length !== order.length)
                            throw new FormInputError("The role list changed. Refresh it and try again")
                        return { type: "set", roleIds }
                    }}
                    fields={(values, edit, disabled) => (
                        <MemberOrderList
                            order={ids(values.order)}
                            roleOf={roleOf}
                            nameOf={nameOf}
                            disabled={disabled}
                            onChange={(next) => edit("order", JSON.stringify(next))}
                        />
                    )}
                />
            )}
            <ConfigForm<"memberlist">
                {...common}
                title="Reset member list order"
                description="Clears every display position, including roles above yours, so the member list follows the role hierarchy again. Needs the server owner or an Administrator"
                submitLabel="Reset order"
                snapshot={{ revision, values: { confirm: false } }}
                operation={() => ({ type: "reset" })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            className="confirm-check"
                            checked={Boolean(values.confirm)}
                            disabled={disabled}
                            onChange={(event) => edit("confirm", event.target.checked)}
                        />
                        Confirm resetting the member list order
                    </label>
                )}
            />
        </div>
    )
}
