import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { CSSProperties, PointerEvent, ReactNode, RefObject, TransitionEvent } from "react"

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

export type EmblemMotion = "lift" | "swing" | "strike" | "spin"

export type LiveObjectName = "toolbox" | "logs-scroll" | "monitoring-telescope" | "transcripts-drawer"

const LIVE_OBJECTS: Record<LiveObjectName, { dir: string; layers: readonly string[] }> = {
    toolbox: {
        dir: "/art/parts/04-toolbox",
        layers: ["outline", "lid", "box", "wrench", "screwdriver", "front"],
    },
    "logs-scroll": {
        dir: "/art/parts/09-logs-scroll",
        layers: ["outline", "bracket", "paper", "top-roll"],
    },
    "monitoring-telescope": {
        dir: "/art/parts/71-monitoring-telescope",
        layers: ["outline", "tripod", "telescope"],
    },
    "transcripts-drawer": {
        dir: "/art/parts/70-transcripts-drawer",
        layers: ["outline", "cabinet", "inside", "files-back", "files-middle", "files-front", "drawer"],
    },
}

/** Moves the light of the living card under the pointer to where the pointer is. One handler serves every card inside */
export function lightFollows(event: PointerEvent<HTMLElement>) {
    const card = (event.target as Element).closest<HTMLElement>(".living")
    if (!card || event.pointerType === "touch") return
    const box = card.getBoundingClientRect()
    card.style.setProperty("--mx", `${((event.clientX - box.left) / box.width) * 100}%`)
    card.style.setProperty("--my", `${((event.clientY - box.top) / box.height) * 100}%`)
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

/** How long the robot's hop takes, and how long it rests before the next one */
const HOP_MS = 760,
    REST_MS = 240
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
    const rigRef = useRef<HTMLSpanElement>(null)
    const [hopping, setHopping] = useState(false)
    // A press answers at once with the squeeze of the style sheet and starts one hop, which plays to its end. Presses during it and in the short
    // rest after it are felt and start nothing, so quick ones neither cut a hop off nor pile up
    const busy = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    useEffect(() => () => clearTimeout(busy.current), [])

    const wind = () => {
        if (busy.current !== undefined || !canAnimateUi()) return
        setHopping(true)
        // On top of where the pointer holds the robot, which a style sheet's animation would throw it out of
        rigRef.current?.animate(
            [
                { transform: "scale(1, 1) translateY(0)" },
                { transform: "scale(1.06, 0.92) translateY(3%)", offset: 0.16 },
                { transform: "scale(0.95, 1.07) translateY(-7%)", offset: 0.44 },
                { transform: "scale(1.03, 0.97) translateY(1%)", offset: 0.72 },
                { transform: "scale(1, 1) translateY(0)" },
            ],
            { duration: HOP_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)", composite: "add" },
        )
        busy.current = setTimeout(() => {
            setHopping(false)
            busy.current = setTimeout(() => (busy.current = undefined), REST_MS)
        }, HOP_MS)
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
                className={`mascot-stage mascot-${size} mascot-interactive${hopping ? " is-boing" : ""}${className ? ` ${className}` : ""}`}
                aria-label="Wind up NeonFlux"
                title="Click to wind up NeonFlux"
                onClick={wind}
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
