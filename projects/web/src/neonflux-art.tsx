import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { CSSProperties, ReactNode, RefObject, TransitionEvent } from "react"
import type { SectionId } from "./dashboard-location"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

/** True only in real browsers with Web Animations support when user/OS motion is enabled */
export function canAnimateUi(): boolean {
    if (typeof document === "undefined" || typeof Element === "undefined") return false
    if (typeof Element.prototype.getAnimations !== "function") return false
    const root = document.documentElement
    if (root.hasAttribute("data-still")) return false
    if (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
        root.getAttribute("data-motion") !== "on"
    ) {
        return false
    }
    return true
}

/** Keeps an overlay or disclosure mounted through its CSS exit transition in live browsers while staying synchronous in jsdom and Still mode */
export function useAnimatedMount(open: boolean, exitMs = 240) {
    const [exiting, setExiting] = useState(false)
    const prevOpenRef = useRef(open)
    const exitMsRef = useRef(exitMs)
    exitMsRef.current = exitMs
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const clearTimer = useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current)
            timerRef.current = null
        }
    }, [])

    const closeNow = useCallback(() => {
        clearTimer()
        setExiting(false)
    }, [clearTimer])

    const closingThisRender = !open && prevOpenRef.current && canAnimateUi()

    useIsomorphicLayoutEffect(() => {
        const wasOpen = prevOpenRef.current
        prevOpenRef.current = open
        if (open) {
            clearTimer()
            setExiting(false)
            return
        }
        if (wasOpen && canAnimateUi()) {
            setExiting(true)
            clearTimer()
            timerRef.current = setTimeout(() => {
                timerRef.current = null
                setExiting(false)
            }, exitMsRef.current + 50)
        } else {
            clearTimer()
            setExiting(false)
        }
    }, [open, clearTimer])

    useEffect(() => clearTimer, [clearTimer])

    const isClosing = !open && (exiting || closingThisRender)
    const mounted = open || isClosing
    const state: "open" | "closing" = open ? "open" : "closing"

    const onTransitionEnd = useCallback(
        (event: TransitionEvent) => {
            if (open || event.target !== event.currentTarget) return
            const element = event.currentTarget
            if (
                typeof element.getAnimations === "function" &&
                element.getAnimations({ subtree: false }).some((animation) => animation.playState === "running")
            ) {
                return
            }
            closeNow()
        },
        [open, closeNow],
    )

    return { mounted, state, isClosing, onTransitionEnd, closeNow }
}

/** Smooth 0fr <-> 1fr disclosure container with animated enter and exit in live browsers and synchronous mount in jsdom */
export function DisclosureCollapse({
    open,
    exitMs = 260,
    className = "",
    children,
}: {
    open: boolean
    exitMs?: number
    className?: string
    children: ReactNode
}) {
    const presence = useAnimatedMount(open, exitMs)
    if (!presence.mounted) return null
    return (
        <div
            className={`disclosure-collapse${className ? ` ${className}` : ""}`}
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
        >
            <div className="disclosure-collapse-inner">{children}</div>
        </div>
    )
}

/** FLIP reorder animator for vertical or wrapped lists whose children carry data-flip-id */
export function useFlipOrder(listRef: RefObject<HTMLElement | null>, orderKey: string | number): void {
    const prevRects = useRef<Map<string, { left: number; top: number }>>(new Map())
    const activeAnims = useRef<Map<HTMLElement, Animation>>(new Map())

    useEffect(() => {
        const anims = activeAnims.current
        return () => {
            for (const anim of anims.values()) anim.cancel()
            anims.clear()
        }
    }, [])

    useIsomorphicLayoutEffect(() => {
        const list = listRef.current
        if (!list) return
        const items = Array.from(list.querySelectorAll<HTMLElement>("[data-flip-id]"))
        const initialListRect = list.getBoundingClientRect()
        const visualPositions = new Map<string, { left: number; top: number }>()
        for (const item of items) {
            const id = item.dataset.flipId
            if (!id || !activeAnims.current.has(item)) continue
            const rect = item.getBoundingClientRect()
            visualPositions.set(id, {
                left: rect.left - initialListRect.left + list.scrollLeft,
                top: rect.top - initialListRect.top + list.scrollTop,
            })
        }

        for (const anim of activeAnims.current.values()) anim.cancel()
        activeAnims.current.clear()

        const finalListRect = list.getBoundingClientRect()
        const nextRects = new Map<string, { left: number; top: number }>()
        for (const item of items) {
            const id = item.dataset.flipId
            if (!id) continue
            const rect = item.getBoundingClientRect()
            nextRects.set(id, {
                left: rect.left - finalListRect.left + list.scrollLeft,
                top: rect.top - finalListRect.top + list.scrollTop,
            })
        }

        if (canAnimateUi() && (prevRects.current.size > 0 || visualPositions.size > 0)) {
            for (const item of items) {
                const id = item.dataset.flipId
                if (!id) continue
                const prev = visualPositions.get(id) ?? prevRects.current.get(id)
                const next = nextRects.get(id)
                if (!prev || !next) continue
                const dx = prev.left - next.left
                const dy = prev.top - next.top
                if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
                if (typeof item.animate !== "function") continue
                const anim = item.animate(
                    [
                        { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
                        { transform: "translate3d(0, 0, 0)" },
                    ],
                    { duration: 260, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
                )
                activeAnims.current.set(item, anim)
                const cleanup = () => {
                    if (activeAnims.current.get(item) === anim) activeAnims.current.delete(item)
                }
                anim.addEventListener?.("finish", cleanup, { once: true })
                anim.addEventListener?.("cancel", cleanup, { once: true })
            }
        }

        prevRects.current = nextRects
    }, [listRef, orderKey])
}

/** Measures the active button in a segmented control and writes --thumb-x / --thumb-w for its sliding thumb */
export function useSlidingThumb(
    containerRef: RefObject<HTMLElement | null>,
    activeKey: string | number | boolean,
): void {
    const observerRef = useRef<ResizeObserver | null>(null)
    const observedContainerRef = useRef<HTMLElement | null>(null)
    const observedChildrenRef = useRef<WeakSet<Element>>(new WeakSet())

    const syncContainer = useCallback((container: HTMLElement) => {
        const active = container.querySelector<HTMLElement>('[aria-pressed="true"], .is-active')
        const first = container.firstElementChild as HTMLElement | null
        const last = container.lastElementChild as HTMLElement | null
        const wrapped = first !== null && last !== null && Math.abs(last.offsetTop - first.offsetTop) > 4
        if (!active || active.offsetWidth <= 0 || wrapped) {
            container.removeAttribute("data-thumb-ready")
            return
        }
        container.style.setProperty("--thumb-x", `${active.offsetLeft}px`)
        container.style.setProperty("--thumb-w", `${active.offsetWidth}px`)
        container.setAttribute("data-thumb-ready", "1")
    }, [])

    useIsomorphicLayoutEffect(() => {
        const container = containerRef.current
        if (!container) {
            if (observerRef.current) {
                observerRef.current.disconnect()
                observerRef.current = null
                observedContainerRef.current = null
                observedChildrenRef.current = new WeakSet()
            }
            return
        }

        syncContainer(container)

        if (observedContainerRef.current !== container) {
            observerRef.current?.disconnect()
            observedContainerRef.current = container
            observedChildrenRef.current = new WeakSet()
            if (typeof ResizeObserver !== "undefined") {
                const observer = new ResizeObserver(() => {
                    if (containerRef.current) syncContainer(containerRef.current)
                })
                observer.observe(container)
                observerRef.current = observer
            }
        }
        if (observerRef.current) {
            for (const child of Array.from(container.children)) {
                if (!observedChildrenRef.current.has(child)) {
                    observedChildrenRef.current.add(child)
                    observerRef.current.observe(child)
                }
            }
        }
    }, [containerRef, activeKey, syncContainer])

    useEffect(() => {
        const onResize = () => {
            if (containerRef.current) syncContainer(containerRef.current)
        }
        window.addEventListener("resize", onResize)
        return () => {
            window.removeEventListener("resize", onResize)
            observerRef.current?.disconnect()
            observerRef.current = null
            observedContainerRef.current = null
            observedChildrenRef.current = new WeakSet()
        }
    }, [containerRef, syncContainer])
}

export type EmblemMotion = "lift" | "swing" | "strike" | "spin"

export type LiveObjectName = "toolbox" | "logs-scroll" | "testing-flask" | "data-database"

export interface SectionArtSpec {
    src: string
    motion: EmblemMotion
}

export const SECTION_ART: Record<Exclude<SectionId, "overview">, SectionArtSpec> = {
    general: { src: "/art/b-24-config-sliders.webp", motion: "lift" },
    presets: { src: "/art/b-37-admin-crown.webp", motion: "lift" },
    sidebar: { src: "/art/b-36-permission-lock.webp", motion: "lift" },
    structure: { src: "/art/b-24-config-sliders.webp", motion: "lift" },
    custom: { src: "/art/b-18-api-book.webp", motion: "lift" },
    auto: { src: "/art/b-18-api-book.webp", motion: "lift" },
    moderation: { src: "/art/b-38-moderation-gavel.webp", motion: "strike" },
    alerts: { src: "/art/b-25-errors-beacon.webp", motion: "swing" },
    lockdown: { src: "/art/b-25-errors-beacon.webp", motion: "swing" },
    antinuke: { src: "/art/b-25-errors-beacon.webp", motion: "swing" },
    jail: { src: "/art/b-38-moderation-gavel.webp", motion: "strike" },
    rights: { src: "/art/b-37-admin-crown.webp", motion: "lift" },
    private: { src: "/art/b-38-moderation-gavel.webp", motion: "strike" },
    cleanup: { src: "/art/b-38-moderation-gavel.webp", motion: "strike" },
    logs: { src: "/art/b-18-api-book.webp", motion: "lift" },
    reaction: { src: "/art/b-51-roles-tags.webp", motion: "swing" },
    autorole: { src: "/art/b-51-roles-tags.webp", motion: "swing" },
    verification: { src: "/art/b-36-permission-lock.webp", motion: "strike" },
    rolepicker: { src: "/art/b-51-roles-tags.webp", motion: "swing" },
    temproles: { src: "/art/b-51-roles-tags.webp", motion: "swing" },
    onboarding: { src: "/art/b-34-welcome-door.webp", motion: "lift" },
    memberlist: { src: "/art/b-35-member-badge.webp", motion: "lift" },
    messages: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    sticky: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    publishing: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    greetings: { src: "/art/b-34-welcome-door.webp", motion: "lift" },
    schedules: { src: "/art/b-13-events-bell.webp", motion: "swing" },
    youtube: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    twitch: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    freegames: { src: "/art/b-46-levels-trophy.webp", motion: "lift" },
    feeds: { src: "/art/b-32-announce-megaphone.webp", motion: "swing" },
    tickets: { src: "/art/b-39-support-lifebuoy.webp", motion: "spin" },
    helpdesk: { src: "/art/b-18-api-book.webp", motion: "lift" },
    showcase: { src: "/art/b-35-member-badge.webp", motion: "lift" },
    profile: { src: "/art/b-35-member-badge.webp", motion: "lift" },
    leveling: { src: "/art/b-46-levels-trophy.webp", motion: "swing" },
    milestones: { src: "/art/b-46-levels-trophy.webp", motion: "swing" },
    suggestions: { src: "/art/b-35-member-badge.webp", motion: "lift" },
    events: { src: "/art/b-13-events-bell.webp", motion: "swing" },
    counters: { src: "/art/b-24-config-sliders.webp", motion: "lift" },
    boards: { src: "/art/b-46-levels-trophy.webp", motion: "swing" },
    reminders: { src: "/art/b-13-events-bell.webp", motion: "swing" },
    giveaways: { src: "/art/b-46-levels-trophy.webp", motion: "swing" },
    voice: { src: "/art/b-42-music-headphones.webp", motion: "swing" },
    lfg: { src: "/art/b-42-music-headphones.webp", motion: "swing" },
    commandrules: { src: "/art/b-18-api-book.webp", motion: "lift" },
    analytics: { src: "/art/b-24-config-sliders.webp", motion: "lift" },
    recovery: { src: "/art/b-25-errors-beacon.webp", motion: "swing" },
    audit: { src: "/art/b-18-api-book.webp", motion: "lift" },
    backup: { src: "/art/b-15-guard-shield.webp", motion: "lift" },
    export: { src: "/art/b-15-guard-shield.webp", motion: "lift" },
    templates: { src: "/art/b-18-api-book.webp", motion: "lift" },
    mcp: { src: "/art/b-18-api-book.webp", motion: "lift" },
}

const LIVE_OBJECTS: Record<LiveObjectName, { dir: string; layers: readonly string[] }> = {
    toolbox: {
        dir: "/art/parts/04-toolbox",
        layers: ["outline", "lid", "box", "wrench", "vial", "front"],
    },
    "logs-scroll": {
        dir: "/art/parts/09-logs-scroll",
        layers: ["outline", "bracket", "paper", "top-roll"],
    },
    "testing-flask": {
        dir: "/art/parts/10-testing-flask",
        layers: ["outline", "flask", "water", "check", "glass", "stopper"],
    },
    "data-database": {
        dir: "/art/parts/12-data-database",
        layers: ["outline", "base", "bottom", "third", "second", "top", "stars"],
    },
}

/** Hand-painted section emblem with hover motion class */
export function ArtEmblem({
    src,
    motion = "lift",
    size = 56,
    className = "",
}: {
    src: string
    motion?: EmblemMotion
    size?: number
    className?: string
}) {
    return (
        <span
            className={`art-emblem art-motion-${motion}${className ? ` ${className}` : ""}`}
            aria-hidden="true"
            style={{ "--emblem-size": `${size}px` } as CSSProperties}
        >
            <img src={src} alt="" width={size} height={size} decoding="async" />
        </span>
    )
}

/** Multi-layer painted illustration whose parts animate independently via CSS */
export function LiveObject({
    name,
    size = 56,
    className = "",
}: {
    name: LiveObjectName
    size?: number
    className?: string
}) {
    const { dir, layers } = LIVE_OBJECTS[name]
    return (
        <span
            className={`live-object live-object-${name}${className ? ` ${className}` : ""}`}
            aria-hidden="true"
            style={{ "--live-size": `${size}px` } as CSSProperties}
        >
            {layers.map((layer) => (
                <img
                    key={layer}
                    className={`live-layer live-layer-${layer}`}
                    src={`${dir}/${layer}.webp`}
                    alt=""
                    width={size}
                    height={size}
                    decoding="async"
                />
            ))}
        </span>
    )
}

/** Articulated seven-layer NeonFlux mascot with anatomical rig and wind-up bounce interaction */
export function NeonFluxMascot({
    size = "hero",
    interactive = false,
    className = "",
}: {
    size?: "hero" | "compact"
    interactive?: boolean
    className?: string
}) {
    const [boing, setBoing] = useState(false)
    const rigRef = useRef<HTMLSpanElement>(null)
    const boingAnimRef = useRef<Animation | null>(null)
    const boingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const boingRaf = useRef<number>(0)

    useEffect(() => {
        return () => {
            if (boingTimer.current !== null) clearTimeout(boingTimer.current)
            if (boingRaf.current) cancelAnimationFrame(boingRaf.current)
            boingAnimRef.current?.cancel()
        }
    }, [])

    const triggerBoing = () => {
        if (!canAnimateUi()) return
        const rig = rigRef.current
        if (rig && typeof rig.animate === "function") {
            boingAnimRef.current?.cancel()
            boingAnimRef.current = rig.animate(
                [
                    { transform: "scale(1, 1) translateY(0)" },
                    { transform: "scale(1.06, 0.92) translateY(3%)", offset: 0.16 },
                    { transform: "scale(0.95, 1.07) translateY(-7%)", offset: 0.44 },
                    { transform: "scale(1.03, 0.97) translateY(1%)", offset: 0.72 },
                    { transform: "scale(1, 1) translateY(0)" },
                ],
                { duration: 640, easing: "cubic-bezier(0.22, 1, 0.36, 1)", composite: "add" },
            )
            return
        }
        if (boingTimer.current !== null) clearTimeout(boingTimer.current)
        if (boingRaf.current) {
            cancelAnimationFrame(boingRaf.current)
            boingRaf.current = 0
        }
        if (boing && typeof requestAnimationFrame === "function") {
            setBoing(false)
            boingRaf.current = requestAnimationFrame(() => {
                boingRaf.current = 0
                setBoing(true)
                boingTimer.current = setTimeout(() => {
                    boingTimer.current = null
                    setBoing(false)
                }, 780)
            })
            return
        }
        setBoing(true)
        boingTimer.current = setTimeout(() => {
            boingTimer.current = null
            setBoing(false)
        }, 780)
    }

    const px = 420
    // Back-to-front paint order: legs -> left-arm -> body -> head -> antenna-star -> key -> right-arm
    const layers = (
        <span ref={rigRef} className="mascot-rig" aria-hidden="true">
            <img
                className="mascot-layer mascot-layer-legs"
                src="/art/mascot/legs.webp"
                alt=""
                width={px}
                height={px}
                decoding="async"
            />
            <span className="mascot-upper">
                <img
                    className="mascot-layer mascot-layer-left-arm"
                    src="/art/mascot/left-arm.webp"
                    alt=""
                    width={px}
                    height={px}
                    decoding="async"
                />
                <img
                    className="mascot-layer mascot-layer-body"
                    src="/art/mascot/body.webp"
                    alt=""
                    width={px}
                    height={px}
                    decoding="async"
                />
                <span className="mascot-head-rig">
                    <img
                        className="mascot-layer mascot-layer-head"
                        src="/art/mascot/head.webp"
                        alt=""
                        width={px}
                        height={px}
                        decoding="async"
                    />
                    <img
                        className="mascot-layer mascot-layer-antenna-star"
                        src="/art/mascot/antenna-star.webp"
                        alt=""
                        width={px}
                        height={px}
                        decoding="async"
                    />
                    <img
                        className="mascot-layer mascot-layer-key"
                        src="/art/mascot/key.webp"
                        alt=""
                        width={px}
                        height={px}
                        decoding="async"
                    />
                </span>
                <img
                    className="mascot-layer mascot-layer-right-arm"
                    src="/art/mascot/right-arm.webp"
                    alt=""
                    width={px}
                    height={px}
                    decoding="async"
                />
            </span>
        </span>
    )

    if (interactive) {
        return (
            <button
                type="button"
                className={`mascot-stage mascot-${size} mascot-interactive${boing ? " is-boing" : ""}${className ? ` ${className}` : ""}`}
                aria-label="Wind up NeonFlux"
                title="Click to wind up NeonFlux"
                onClick={triggerBoing}
            >
                {layers}
            </button>
        )
    }

    return (
        <span className={`mascot-stage mascot-${size}${className ? ` ${className}` : ""}`} aria-hidden="true">
            {layers}
        </span>
    )
}
