import { type RefObject, useEffect, useLayoutEffect, useSyncExternalStore } from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

const MOTION_STORAGE_KEY = "nf.motion"
const TILT_CARD_SELECTOR =
    ".starter-card, .preset-card, .server-card, .active-switchboard-grid .feature-card, .quick-launch-grid .feature-card"

function readStoredMotion(): "on" | "off" | null {
    try {
        if (typeof window === "undefined") return null
        const raw = window.localStorage.getItem(MOTION_STORAGE_KEY)
        return raw === "on" || raw === "off" ? raw : null
    } catch {
        return null
    }
}

function systemPrefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function readInitialMotion(): boolean {
    const stored = readStoredMotion()
    if (stored) return stored === "on"
    if (typeof document !== "undefined" && document.documentElement.hasAttribute("data-still")) return false
    return !systemPrefersReducedMotion()
}

function applyDocumentMotion(enabled: boolean): void {
    if (typeof document === "undefined") return
    document.documentElement.toggleAttribute("data-still", !enabled)
    document.documentElement.dataset.motion = enabled ? "on" : "off"
}

let motionEnabled = true
let motionHydrated = false
const motionListeners = new Set<() => void>()
let detachMotionEnvironment: (() => void) | null = null

function notifyMotion(): void {
    for (const listener of [...motionListeners]) listener()
}

function getMotionSnapshot(): boolean {
    return motionHydrated ? motionEnabled : true
}

function getMotionServerSnapshot(): boolean {
    return true
}

function setMotionState(next: boolean): void {
    const previous = getMotionSnapshot()
    motionEnabled = next
    motionHydrated = true
    applyDocumentMotion(next)
    if (getMotionSnapshot() !== previous) notifyMotion()
}

function attachMotionEnvironment(): void {
    if (detachMotionEnvironment || typeof window === "undefined") return
    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== MOTION_STORAGE_KEY) return
        const next = event.newValue === "on" ? true : event.newValue === "off" ? false : !systemPrefersReducedMotion()
        setMotionState(next)
    }
    window.addEventListener("storage", onStorage)
    const query = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
    const onMedia = (event?: MediaQueryListEvent) => {
        if (readStoredMotion() === null) {
            const reduced = typeof event?.matches === "boolean" ? event.matches : Boolean(query?.matches)
            setMotionState(!reduced)
        }
    }
    query?.addEventListener?.("change", onMedia)
    detachMotionEnvironment = () => {
        window.removeEventListener("storage", onStorage)
        query?.removeEventListener?.("change", onMedia)
    }
}

function subscribeMotion(listener: () => void): () => void {
    motionListeners.add(listener)
    attachMotionEnvironment()
    return () => {
        motionListeners.delete(listener)
        if (motionListeners.size === 0) {
            detachMotionEnvironment?.()
            detachMotionEnvironment = null
            motionHydrated = false
            motionEnabled = true
        }
    }
}

function syncMotionOnMount(): void {
    if (motionHydrated || typeof window === "undefined") return
    setMotionState(readInitialMotion())
}

/** Flips the shared motion preference, persists nf.motion, updates data-still synchronously, and notifies subscribers */
export function toggleMotionPreference(): void {
    const current = motionHydrated ? motionEnabled : readInitialMotion()
    const next = !current
    try {
        if (typeof window !== "undefined") {
            window.localStorage.setItem(MOTION_STORAGE_KEY, next ? "on" : "off")
        }
    } catch {}
    setMotionState(next)
}

/** Subscribes directly to the shared motion store. Returns true until client mount so SSR and initial hydration match */
export function useMotionEnabled(): boolean {
    const enabled = useSyncExternalStore(subscribeMotion, getMotionSnapshot, getMotionServerSnapshot)
    useIsomorphicLayoutEffect(() => {
        syncMotionOnMount()
    }, [])
    return enabled
}

/** Shared motion preference matching the public site's nf.motion key and data-still attribute.
 *  Initializes to true so SSR and initial client hydration match, then syncs stored/system preference on mount */
export function useMotionPreference(): { enabled: boolean; toggle: () => void } {
    const enabled = useMotionEnabled()
    return { enabled, toggle: toggleMotionPreference }
}

function clearTiltCard(card: HTMLElement | null): void {
    if (!card) return
    delete card.dataset.tilting
    card.style.removeProperty("--rx")
    card.style.removeProperty("--ry")
    card.style.removeProperty("--tx")
    card.style.removeProperty("--ty")
    card.style.removeProperty("--gx")
    card.style.removeProperty("--gy")
}

/** Delegated 2.5D pointer tilt and specular tracking for interactive dashboard cards */
export function useCardTilt<T extends HTMLElement>(containerRef: RefObject<T | null>, enabled?: boolean): void {
    useEffect(() => {
        const container = containerRef.current
        if (!container || typeof window === "undefined") return
        if (enabled === false) return
        if (
            typeof window.matchMedia !== "function" ||
            !window.matchMedia("(hover: hover) and (pointer: fine)").matches
        ) {
            return
        }

        let activeCard: HTMLElement | null = null
        let pendingCard: HTMLElement | null = null
        let pendingX = 0
        let pendingY = 0
        let raf = 0
        let listening = false

        const resetActive = () => {
            if (raf) {
                window.cancelAnimationFrame(raf)
                raf = 0
            }
            pendingCard = null
            clearTiltCard(activeCard)
            activeCard = null
        }

        const applyTilt = () => {
            raf = 0
            const card = pendingCard
            pendingCard = null
            if (card !== activeCard) {
                clearTiltCard(activeCard)
                activeCard = card
            }
            if (!card || !card.isConnected) {
                activeCard = null
                return
            }
            const rect = card.getBoundingClientRect()
            if (!rect.width || !rect.height) return
            const px = Math.max(0, Math.min(1, (pendingX - rect.left) / rect.width))
            const py = Math.max(0, Math.min(1, (pendingY - rect.top) / rect.height))
            const nx = px * 2 - 1
            const ny = py * 2 - 1
            const maxTilt = Math.max(1.2, Math.min(2.4, 620 / Math.max(rect.width, rect.height)))
            card.dataset.tilting = "on"
            card.style.setProperty("--rx", `${(-ny * maxTilt).toFixed(2)}deg`)
            card.style.setProperty("--ry", `${(nx * maxTilt).toFixed(2)}deg`)
            card.style.setProperty("--tx", `${(nx * 8).toFixed(2)}px`)
            card.style.setProperty("--ty", `${(ny * 6).toFixed(2)}px`)
            card.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`)
            card.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`)
        }

        const onPointerMove = (event: PointerEvent) => {
            if (event.pointerType === "touch") {
                resetActive()
                return
            }
            const target = event.target instanceof Element ? event.target : null
            const card = target?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null
            if (!card || !container.contains(card)) {
                resetActive()
                return
            }
            if (activeCard && card !== activeCard) {
                clearTiltCard(activeCard)
                activeCard = null
            }
            pendingCard = card
            pendingX = event.clientX
            pendingY = event.clientY
            if (!raf) raf = window.requestAnimationFrame(applyTilt)
        }

        const onPointerOut = (event: PointerEvent) => {
            if (!activeCard && !pendingCard) return
            const related = event.relatedTarget instanceof Node ? event.relatedTarget : null
            if (!related || !container.contains(related)) {
                resetActive()
                return
            }
            const nextCard = related instanceof Element ? related.closest<HTMLElement>(TILT_CARD_SELECTOR) : null
            const tracked = pendingCard ?? activeCard
            if (nextCard !== tracked) resetActive()
        }

        const onPointerLeave = () => resetActive()

        const attach = () => {
            if (listening) return
            listening = true
            container.addEventListener("pointermove", onPointerMove, { passive: true })
            container.addEventListener("pointerout", onPointerOut, { passive: true })
            container.addEventListener("pointerleave", onPointerLeave, { passive: true })
            container.addEventListener("pointercancel", resetActive, { passive: true })
            window.addEventListener("scroll", resetActive, { passive: true, capture: true })
            window.addEventListener("blur", resetActive)
        }

        const detach = () => {
            if (!listening) return
            listening = false
            container.removeEventListener("pointermove", onPointerMove)
            container.removeEventListener("pointerout", onPointerOut)
            container.removeEventListener("pointerleave", onPointerLeave)
            container.removeEventListener("pointercancel", resetActive)
            window.removeEventListener("scroll", resetActive, true)
            window.removeEventListener("blur", resetActive)
            resetActive()
        }

        if (enabled === true) {
            attach()
            return detach
        }

        // Subscribe imperatively to the motion store so toggling Animations updates tilt without re-rendering the caller
        const sync = () => {
            if (getMotionSnapshot()) attach()
            else detach()
        }
        const unsubscribe = subscribeMotion(sync)
        syncMotionOnMount()
        sync()

        return () => {
            unsubscribe()
            detach()
        }
    }, [containerRef, enabled])
}

function MotionToggleView({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
    return (
        <button
            type="button"
            className="motion-toggle"
            role="switch"
            aria-checked={enabled}
            aria-label="Animations"
            onClick={onToggle}
        >
            <svg
                className="motion-icon"
                viewBox="-15 0 54 24"
                width="22"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                aria-hidden="true"
            >
                <g className="motion-wave-strip">
                    <path
                        className="motion-wave-a"
                        d="M-15 9.5 C-11.25 4.5 -7.5 4.5 -3.75 9.5 C0 14.5 3.75 14.5 7.5 9.5 C11.25 4.5 15 4.5 18.75 9.5 C22.5 14.5 26.25 14.5 30 9.5 C33.75 4.5 37.5 4.5 41.25 9.5"
                    />
                    <path
                        className="motion-wave-b"
                        d="M-15 15 C-11.25 10 -7.5 10 -3.75 15 C0 20 3.75 20 7.5 15 C11.25 10 15 10 18.75 15 C22.5 20 26.25 20 30 15 C33.75 10 37.5 10 41.25 15"
                    />
                </g>
            </svg>
            <span className="motion-track" aria-hidden="true">
                <span className="motion-thumb" />
            </span>
            <span className="motion-label">Animations</span>
        </button>
    )
}

function ConnectedMotionToggle({ onToggle }: { onToggle?: (() => void) | undefined }) {
    const motion = useMotionPreference()
    return <MotionToggleView enabled={motion.enabled} onToggle={onToggle ?? motion.toggle} />
}

/** Header switch controlling dashboard ambient lava blobs and UI motion */
export function MotionToggle({
    enabled,
    onToggle,
}: {
    enabled?: boolean | undefined
    onToggle?: (() => void) | undefined
}) {
    if (enabled === undefined) {
        return <ConnectedMotionToggle onToggle={onToggle} />
    }
    return <MotionToggleView enabled={enabled} onToggle={onToggle ?? toggleMotionPreference} />
}
