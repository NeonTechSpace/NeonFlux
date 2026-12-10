import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

const MOTION_STORAGE_KEY = "nf.motion"
const STATIC_PHASE_SECONDS = 29.0
const SIM_MAX_SUBSTEP = 0.05
const BASAL_COUNT = 3
const FREE_COUNT = 7
const BLOB_COUNT = BASAL_COUNT + FREE_COUNT

const TILT_CARD_SELECTOR =
    ".starter-card, .preset-card, .server-card, .active-switchboard-grid .feature-card, .quick-launch-grid .feature-card"

// Deep NeonFlux cosmic wax palette shared between WebGL GLSL and Canvas2D
const COLOR_COBALT: readonly [number, number, number] = [0.18, 0.36, 0.88]
const COLOR_INDIGO: readonly [number, number, number] = [0.3, 0.27, 0.86]
const COLOR_VIOLET: readonly [number, number, number] = [0.48, 0.24, 0.88]
const COLOR_AMETHYST: readonly [number, number, number] = [0.6, 0.26, 0.86]
const COLOR_ROSE: readonly [number, number, number] = [0.84, 0.24, 0.56]

interface BasalLobeSpec {
    baseX: number
    ampX: number
    freqX: number
    phaseX: number
    baseY: number
    ampY: number
    freqY: number
    phaseY: number
    radius: number
    stretchY: number
    color: readonly [number, number, number]
}

interface FreeBlobSeed {
    x: number
    y: number
    vx: number
    vy: number
    temp: number
    baseR: number
    phase: number
    heatRate: number
    coolRate: number
    buoyancy: number
    laneX: number
    color: readonly [number, number, number]
}

interface FreeBlobState {
    x: number
    y: number
    vx: number
    vy: number
    temp: number
    baseR: number
    phase: number
    heatRate: number
    coolRate: number
    buoyancy: number
    laneX: number
}

interface LavaSimState {
    time: number
    blobs: FreeBlobState[]
    axScratch: Float64Array
    ayScratch: Float64Array
}

// Three wide basal reservoir lobes simmering along the bottom heating element
const BASAL_LOBES: readonly BasalLobeSpec[] = [
    {
        baseX: -0.48,
        ampX: 0.036,
        freqX: 0.068,
        phaseX: 0.5,
        baseY: -0.54,
        ampY: 0.015,
        freqY: 0.11,
        phaseY: 0.4,
        radius: 0.192,
        stretchY: 0.62,
        color: COLOR_INDIGO,
    },
    {
        baseX: 0.02,
        ampX: 0.04,
        freqX: 0.058,
        phaseX: 2.3,
        baseY: -0.548,
        ampY: 0.016,
        freqY: 0.095,
        phaseY: 2.1,
        radius: 0.208,
        stretchY: 0.62,
        color: COLOR_VIOLET,
    },
    {
        baseX: 0.5,
        ampX: 0.035,
        freqX: 0.064,
        phaseX: 4.1,
        baseY: -0.535,
        ampY: 0.015,
        freqY: 0.105,
        phaseY: 4.4,
        radius: 0.184,
        stretchY: 0.62,
        color: COLOR_ROSE,
    },
]

// Seven free thermal-buoyancy wax globules (2 large, 3 medium, 2 small droplets) with staggered heat rates
const FREE_BLOB_SEEDS: readonly FreeBlobSeed[] = [
    {
        x: -0.52,
        y: -0.34,
        vx: 0.002,
        vy: 0.03,
        temp: 0.86,
        baseR: 0.13,
        phase: 0.4,
        heatRate: 0.235,
        coolRate: 0.225,
        buoyancy: 0.172,
        laneX: -0.5,
        color: COLOR_COBALT,
    },
    {
        x: 0.48,
        y: 0.26,
        vx: -0.003,
        vy: -0.024,
        temp: 0.14,
        baseR: 0.118,
        phase: 2.3,
        heatRate: 0.215,
        coolRate: 0.208,
        buoyancy: 0.164,
        laneX: 0.48,
        color: COLOR_ROSE,
    },
    {
        x: -0.22,
        y: 0.34,
        vx: 0.004,
        vy: 0.002,
        temp: 0.38,
        baseR: 0.102,
        phase: 4.1,
        heatRate: 0.265,
        coolRate: 0.255,
        buoyancy: 0.182,
        laneX: -0.24,
        color: COLOR_VIOLET,
    },
    {
        x: 0.22,
        y: -0.45,
        vx: -0.002,
        vy: 0.001,
        temp: 0.56,
        baseR: 0.094,
        phase: 1.5,
        heatRate: 0.285,
        coolRate: 0.274,
        buoyancy: 0.188,
        laneX: 0.24,
        color: COLOR_AMETHYST,
    },
    {
        x: 0.58,
        y: -0.06,
        vx: -0.004,
        vy: 0.036,
        temp: 0.88,
        baseR: 0.089,
        phase: 5.2,
        heatRate: 0.25,
        coolRate: 0.242,
        buoyancy: 0.178,
        laneX: 0.56,
        color: COLOR_AMETHYST,
    },
    {
        x: -0.58,
        y: 0.06,
        vx: 0.005,
        vy: -0.038,
        temp: 0.12,
        baseR: 0.072,
        phase: 3.1,
        heatRate: 0.325,
        coolRate: 0.312,
        buoyancy: 0.2,
        laneX: -0.56,
        color: COLOR_COBALT,
    },
    {
        x: 0.02,
        y: -0.18,
        vx: 0.003,
        vy: 0.042,
        temp: 0.9,
        baseR: 0.064,
        phase: 0.9,
        heatRate: 0.355,
        coolRate: 0.342,
        buoyancy: 0.206,
        laneX: 0.02,
        color: COLOR_INDIGO,
    },
]

const BLOB_COLORS: readonly (readonly [number, number, number])[] = [
    ...BASAL_LOBES.map((lobe) => lobe.color),
    ...FREE_BLOB_SEEDS.map((seed) => seed.color),
]

const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() {
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;
uniform float u_mobileScale;
uniform vec4 u_blobs[${BLOB_COUNT}];
uniform vec3 u_colors[${BLOB_COUNT}];

void main() {
    vec2 uv = gl_FragCoord.xy / u_res - 0.5;
    float aspect = u_res.x / max(u_res.y, 1.0);
    vec2 p = vec2(uv.x * aspect, uv.y);

    vec2 wp = p + vec2(
        sin(p.y * 4.2 + u_time * 0.28) * 0.018 + cos(p.y * 7.1 - u_time * 0.19) * 0.008,
        cos(p.x * 3.8 - u_time * 0.24) * 0.015 + sin(p.x * 6.5 + u_time * 0.17) * 0.007
    );

    float field = 0.0;
    vec3 weighted = vec3(0.0);

    for (int i = 0; i < ${BLOB_COUNT}; i++) {
        vec4 b = u_blobs[i];
        vec2 d = wp - b.xy;
        float sy = b.w;
        vec2 ds = vec2(d.x * sy, d.y / sy);
        float d2 = dot(ds, ds) + 0.0026;
        float c = b.z / d2;
        field += c;
        weighted += u_colors[i] * c;
    }

    float body = smoothstep(0.82, 1.26, field);
    vec3 baseCol = weighted / max(field, 0.0001);

    float heat = 1.0 - smoothstep(-0.50, 0.36, uv.y);
    vec3 warmWax = mix(baseCol, vec3(0.84, 0.24, 0.56), 0.30);
    vec3 coolWax = baseCol * vec3(0.82, 0.94, 1.12);
    vec3 litWax = clamp(mix(coolWax, warmWax, heat), 0.0, 1.0);

    float thinRim = smoothstep(0.78, 1.08, field) * (1.0 - smoothstep(1.08, 1.85, field));
    float coreFill = smoothstep(0.95, 2.4, field);
    vec3 waxCol = mix(litWax * 0.86, litWax * 1.06, coreFill * 0.65)
        + litWax * thinRim * 0.07
        + vec3(0.16, 0.05, 0.14) * heat * body * (0.28 + 0.24 * coreFill);
    waxCol = clamp(waxCol, 0.0, 1.0);

    float lane = mix(0.58, 1.0, smoothstep(0.18, 0.46, abs(uv.x)));
    float waxAlpha = (0.20 + 0.09 * coreFill) * lane * u_mobileScale;
    float halo = smoothstep(0.32, 0.96, field) * (1.0 - body) * 0.06;
    float coilY = (uv.y + 0.54) * 4.8;
    float coilGlow = exp(-coilY * coilY) * 0.055 * (0.65 + 0.35 * exp(-uv.x * uv.x * 2.4)) * u_mobileScale;

    float bodyW = body * waxAlpha;
    float haloW = halo * lane * u_mobileScale;
    float coilW = coilGlow * (0.55 + 0.45 * lane);
    float totalW = bodyW + haloW + coilW;
    float alpha = clamp(totalW, 0.0, 0.30);

    vec3 haloCol = litWax * 0.82;
    vec3 coilCol = mix(vec3(0.24, 0.34, 0.88), vec3(0.84, 0.24, 0.56), smoothstep(-0.42, 0.42, uv.x));
    vec3 outCol = clamp((waxCol * bodyW + haloCol * haloW + coilCol * coilW) / max(totalW, 0.0001), 0.0, 1.0);

    vec3 p3 = fract(vec3(gl_FragCoord.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    float dither = (fract((p3.x + p3.y) * p3.z) - 0.5) / 255.0;
    float dAlpha = alpha > 0.001 ? clamp(alpha + dither, 0.0, 0.30) : 0.0;
    vec3 premul = dAlpha > 0.0 ? clamp(outCol * dAlpha + vec3(dither), 0.0, dAlpha) : vec3(0.0);
    gl_FragColor = vec4(premul, dAlpha);
}
`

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

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value
}

function clamp01(x: number): number {
    return x <= 0 ? 0 : x >= 1 ? 1 : x
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp01((x - edge0) / (edge1 - edge0))
    return t * t * (3 - 2 * t)
}

function fract(x: number): number {
    return x - Math.floor(x)
}

function hashDither(x: number, y: number): number {
    let p3x = fract(x * 0.1031)
    let p3y = fract(y * 0.1031)
    let p3z = fract(x * 0.1031)
    const d = p3x * (p3y + 33.33) + p3y * (p3z + 33.33) + p3z * (p3x + 33.33)
    p3x += d
    p3y += d
    p3z += d
    return (fract((p3x + p3y) * p3z) - 0.5) / 255
}

function stepLavaSub(state: LavaSimState, dt: number): void {
    state.time += dt
    const t = state.time
    const blobs = state.blobs
    const count = blobs.length
    const ax = state.axScratch
    const ay = state.ayScratch

    for (let i = 0; i < count; i++) {
        const b = blobs[i]!
        // Bottom heating zone warms wax toward 1.0, top cooling zone cools toward 0.0, mid-column keeps thermal inertia
        if (b.y < -0.26) {
            const zone = smoothstep(-0.26, -0.49, b.y)
            b.temp += (1 - b.temp) * b.heatRate * (zone * zone) * dt
        } else if (b.y > 0.14) {
            const zone = smoothstep(0.14, 0.4, b.y)
            b.temp += (0 - b.temp) * b.coolRate * (zone * zone) * dt
        }
        b.temp = clamp01(b.temp)

        let accelY = (b.temp - 0.5) * b.buoyancy

        // Gentle basal pool cohesion and top meniscus surface tension create authentic lava-lamp thermal hysteresis
        if (b.y < -0.34) {
            const poolDepth = smoothstep(-0.34, -0.47, b.y)
            const warmingHold = smoothstep(0.42, 0.56, b.temp) * smoothstep(0.84, 0.62, b.temp)
            accelY -= poolDepth * warmingHold * 0.095
        }
        if (b.y > 0.24) {
            const capDepth = smoothstep(0.24, 0.37, b.y)
            const coolingHold = smoothstep(0.58, 0.44, b.temp) * smoothstep(0.16, 0.38, b.temp)
            accelY += capDepth * coolingHold * 0.095
        }

        let accelX =
            Math.sin(b.y * 2.4 + t * 0.09 + b.phase) * 0.014 +
            Math.cos(b.y * 1.5 - t * 0.06 + b.phase * 1.7) * 0.005 +
            (b.laneX - b.x) * 0.015

        if (b.y < -0.47) accelY += (-0.47 - b.y) * 1.4
        if (b.y > 0.38) accelY -= (b.y - 0.38) * 1.4
        if (b.x < -0.62) accelX += (-0.62 - b.x) * 0.6
        if (b.x > 0.62) accelX -= (b.x - 0.62) * 0.6

        ax[i] = accelX
        ay[i] = accelY
    }

    // Soft capillary attraction for liquid-wax bridges plus a gentle core cushion so merged blobs slowly shear apart
    for (let i = 0; i < count; i++) {
        const bi = blobs[i]!
        for (let j = i + 1; j < count; j++) {
            const bj = blobs[j]!
            const dx = bj.x - bi.x
            const dy = bj.y - bi.y
            const dist = Math.hypot(dx, dy)
            const rSum = bi.baseR + bj.baseR
            if (dist > 0.0001 && dist < 2.2 * rSum) {
                const nx = dx / dist
                const ny = dy / dist
                const core = 0.75 * rSum
                if (dist < core) {
                    const overlap = (core - dist) / core
                    const repel = overlap * 0.032
                    ax[i] = ax[i]! - nx * repel
                    ay[i] = ay[i]! - ny * repel * 0.4
                    ax[j] = ax[j]! + nx * repel
                    ay[j] = ay[j]! + ny * repel * 0.4
                    const shear = overlap * 0.016 * (bi.phase < bj.phase ? 1 : -1)
                    ax[i] = ax[i]! - ny * shear
                    ax[j] = ax[j]! + ny * shear
                } else {
                    const u = (dist - core) / (1.45 * rSum)
                    const pull = Math.sin(u * Math.PI) * 0.006
                    ax[i] = ax[i]! + nx * pull
                    ay[i] = ay[i]! + ny * pull * 0.5
                    ax[j] = ax[j]! - nx * pull
                    ay[j] = ay[j]! - ny * pull * 0.5
                }
            }
        }
    }

    const dragX = Math.exp(-1.8 * dt)
    const dragY = Math.exp(-1.6 * dt)
    for (let i = 0; i < count; i++) {
        const b = blobs[i]!
        b.vx = clamp((b.vx + ax[i]! * dt) * dragX, -0.04, 0.04)
        b.vy = clamp((b.vy + ay[i]! * dt) * dragY, -0.055, 0.055)
        b.x += b.vx * dt
        b.y += b.vy * dt
        if (b.x < -0.72) {
            b.x = -0.72
            b.vx = Math.abs(b.vx) * 0.3
        } else if (b.x > 0.72) {
            b.x = 0.72
            b.vx = -Math.abs(b.vx) * 0.3
        }
        if (b.y < -0.49) {
            b.y = -0.49
            b.vy = Math.abs(b.vy) * 0.15
        } else if (b.y > 0.4) {
            b.y = 0.4
            b.vy = -Math.abs(b.vy) * 0.15
        }
    }
}

function stepLavaSim(state: LavaSimState, dt: number): void {
    if (dt <= 0) return
    const steps = Math.max(1, Math.ceil(dt / SIM_MAX_SUBSTEP))
    const subDt = dt / steps
    for (let s = 0; s < steps; s++) {
        stepLavaSub(state, subDt)
    }
}

function createPrewarmedLavaState(): LavaSimState {
    const state: LavaSimState = {
        time: 0,
        blobs: FREE_BLOB_SEEDS.map((seed) => ({
            x: seed.x,
            y: seed.y,
            vx: seed.vx,
            vy: seed.vy,
            temp: seed.temp,
            baseR: seed.baseR,
            phase: seed.phase,
            heatRate: seed.heatRate,
            coolRate: seed.coolRate,
            buoyancy: seed.buoyancy,
            laneX: seed.laneX,
        })),
        axScratch: new Float64Array(FREE_COUNT),
        ayScratch: new Float64Array(FREE_COUNT),
    }
    stepLavaSim(state, STATIC_PHASE_SECONDS)
    return state
}

function packLavaBlobs(state: LavaSimState, aspect: number, out: Float32Array): void {
    const spreadX = Math.max(0.42, Math.min(aspect * 0.64, 1.18))
    const t = state.time

    for (let i = 0; i < BASAL_COUNT; i++) {
        const lobe = BASAL_LOBES[i]!
        const base = i * 4
        out[base] = (lobe.baseX + Math.sin(t * lobe.freqX + lobe.phaseX) * lobe.ampX) * spreadX
        out[base + 1] = lobe.baseY + Math.sin(t * lobe.freqY + lobe.phaseY) * lobe.ampY
        out[base + 2] = lobe.radius * lobe.radius
        out[base + 3] = lobe.stretchY + Math.cos(t * lobe.freqY * 0.7 + lobe.phaseX) * 0.02
    }

    for (let i = 0; i < FREE_COUNT; i++) {
        const b = state.blobs[i]!
        const base = (BASAL_COUNT + i) * 4
        out[base] = b.x * spreadX
        out[base + 1] = b.y
        out[base + 2] = b.baseR * b.baseR
        out[base + 3] = 0.9 + clamp(Math.abs(b.vy) * 5.0, 0, 0.28)
    }
}

interface Renderer {
    resize: (width: number, height: number, qualityScale?: number) => void
    draw: (state: LavaSimState) => void
    dispose: () => void
}

function createWebGLRenderer(canvas: HTMLCanvasElement): Renderer | null {
    let gl: WebGLRenderingContext | null = null
    try {
        gl = canvas.getContext("webgl", {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            powerPreference: "low-power",
            preserveDrawingBuffer: false,
        })
    } catch {
        return null
    }
    if (!gl) return null

    const compile = (type: number, source: string) => {
        const shader = gl!.createShader(type)
        if (!shader) return null
        gl!.shaderSource(shader, source)
        gl!.compileShader(shader)
        if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
            gl!.deleteShader(shader)
            return null
        }
        return shader
    }

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER)
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
    if (!vs || !fs) {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
        return null
    }

    const program = gl.createProgram()
    if (!program) {
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        return null
    }
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        return null
    }

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)

    const posLoc = gl.getAttribLocation(program, "a_pos")
    const resLoc = gl.getUniformLocation(program, "u_res")
    const timeLoc = gl.getUniformLocation(program, "u_time")
    const mobileScaleLoc = gl.getUniformLocation(program, "u_mobileScale")
    const blobsLoc = gl.getUniformLocation(program, "u_blobs")
    const colorsLoc = gl.getUniformLocation(program, "u_colors")

    gl.useProgram(program)
    gl.enableVertexAttribArray(posLoc)
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)
    const colorData = new Float32Array(BLOB_COLORS.flatMap((color) => color))
    gl.uniform3fv(colorsLoc, colorData)

    const blobData = new Float32Array(BLOB_COUNT * 4)
    let renderWidth = 1
    let renderHeight = 1

    return {
        resize(width, height, qualityScale = 1) {
            const baseScale = Math.min(0.75, 1024 / Math.max(width, 1))
            const scale = baseScale * qualityScale
            const nextWidth = Math.max(1, Math.round(width * scale))
            const nextHeight = Math.max(1, Math.round(height * scale))
            if (
                nextWidth === renderWidth &&
                nextHeight === renderHeight &&
                canvas.width === nextWidth &&
                canvas.height === nextHeight
            ) {
                return
            }
            renderWidth = nextWidth
            renderHeight = nextHeight
            canvas.width = renderWidth
            canvas.height = renderHeight
            gl!.viewport(0, 0, renderWidth, renderHeight)
        },
        draw(state) {
            const aspect = renderWidth / Math.max(renderHeight, 1)
            const mobileScale = aspect < 0.85 ? 0.78 : 1.0
            packLavaBlobs(state, aspect, blobData)
            gl!.useProgram(program)
            gl!.uniform2f(resLoc, renderWidth, renderHeight)
            gl!.uniform1f(timeLoc, state.time)
            gl!.uniform1f(mobileScaleLoc, mobileScale)
            gl!.uniform4fv(blobsLoc, blobData)
            gl!.clearColor(0, 0, 0, 0)
            gl!.clear(gl!.COLOR_BUFFER_BIT)
            gl!.drawArrays(gl!.TRIANGLES, 0, 3)
        },
        dispose() {
            if (buffer) gl!.deleteBuffer(buffer)
            gl!.deleteProgram(program)
            gl!.deleteShader(vs)
            gl!.deleteShader(fs)
        },
    }
}

function createCanvas2DRenderer(canvas: HTMLCanvasElement): Renderer | null {
    let ctx: CanvasRenderingContext2D | null = null
    try {
        ctx = canvas.getContext("2d")
    } catch {
        return null
    }
    if (!ctx) return null

    const blobData = new Float32Array(BLOB_COUNT * 4)
    const bx = new Float32Array(BLOB_COUNT)
    const by = new Float32Array(BLOB_COUNT)
    const br2 = new Float32Array(BLOB_COUNT)
    const bsy2 = new Float32Array(BLOB_COUNT)
    const binvSy2 = new Float32Array(BLOB_COUNT)
    const bcr = new Float32Array(BLOB_COUNT)
    const bcg = new Float32Array(BLOB_COUNT)
    const bcb = new Float32Array(BLOB_COUNT)
    for (let i = 0; i < BLOB_COUNT; i++) {
        const color = BLOB_COLORS[i]!
        bcr[i] = color[0]
        bcg[i] = color[1]
        bcb[i] = color[2]
    }

    let gridW = 0
    let gridH = 0
    let imageData: ImageData | null = null
    let pXTable = new Float32Array(0)
    let warpYTable = new Float32Array(0)
    let laneTable = new Float32Array(0)
    let coilXFactorTable = new Float32Array(0)
    let coilColRTable = new Float32Array(0)
    let coilColGTable = new Float32Array(0)
    let coilColBTable = new Float32Array(0)

    return {
        resize(width, height) {
            const aspect = Math.max(0.4, width / Math.max(height, 1))
            const nextW = aspect >= 1 ? 144 : 96
            const nextH = Math.max(64, Math.round(nextW / aspect))
            if (imageData && nextW === gridW && nextH === gridH && canvas.width === nextW && canvas.height === nextH) {
                return
            }
            gridW = nextW
            gridH = nextH
            canvas.width = gridW
            canvas.height = gridH
            imageData = ctx!.createImageData(gridW, gridH)
            pXTable = new Float32Array(gridW)
            warpYTable = new Float32Array(gridW)
            laneTable = new Float32Array(gridW)
            coilXFactorTable = new Float32Array(gridW)
            coilColRTable = new Float32Array(gridW)
            coilColGTable = new Float32Array(gridW)
            coilColBTable = new Float32Array(gridW)
            const actualAspect = gridW / Math.max(gridH, 1)
            for (let px = 0; px < gridW; px++) {
                const uvX = (px + 0.5) / gridW - 0.5
                pXTable[px] = uvX * actualAspect
                laneTable[px] = 0.58 + 0.42 * smoothstep(0.18, 0.46, Math.abs(uvX))
                coilXFactorTable[px] = 0.65 + 0.35 * Math.exp(-uvX * uvX * 2.4)
                const coilT = smoothstep(-0.42, 0.42, uvX)
                coilColRTable[px] = 0.24 + (0.84 - 0.24) * coilT
                coilColGTable[px] = 0.34 + (0.24 - 0.34) * coilT
                coilColBTable[px] = 0.88 + (0.56 - 0.88) * coilT
            }
        },
        draw(state) {
            if (!imageData) return
            const aspect = gridW / Math.max(gridH, 1)
            const mobileScale = aspect < 0.85 ? 0.78 : 1.0
            const time = state.time
            packLavaBlobs(state, aspect, blobData)
            for (let i = 0; i < BLOB_COUNT; i++) {
                const base = i * 4
                bx[i] = blobData[base]!
                by[i] = blobData[base + 1]!
                br2[i] = blobData[base + 2]!
                const sy = blobData[base + 3]!
                const sy2 = sy * sy
                bsy2[i] = sy2
                binvSy2[i] = 1 / sy2
            }

            const tWarpY1 = time * 0.24
            const tWarpY2 = time * 0.17
            for (let px = 0; px < gridW; px++) {
                const pX = pXTable[px]!
                warpYTable[px] = Math.cos(pX * 3.8 - tWarpY1) * 0.015 + Math.sin(pX * 6.5 + tWarpY2) * 0.007
            }

            const tWarpX1 = time * 0.28
            const tWarpX2 = time * 0.19
            const pixels = imageData.data

            for (let py = 0; py < gridH; py++) {
                const uvY = 0.5 - (py + 0.5) / gridH
                const warpX = Math.sin(uvY * 4.2 + tWarpX1) * 0.018 + Math.cos(uvY * 7.1 - tWarpX2) * 0.008
                const heat = 1 - smoothstep(-0.5, 0.36, uvY)
                const coilY = (uvY + 0.54) * 4.8
                const coilBand = Math.exp(-coilY * coilY) * 0.055 * mobileScale

                for (let px = 0; px < gridW; px++) {
                    const wpX = pXTable[px]! + warpX
                    const wpY = uvY + warpYTable[px]!

                    let field = 0
                    let wr = 0
                    let wg = 0
                    let wb = 0

                    for (let i = 0; i < BLOB_COUNT; i++) {
                        const dx = wpX - bx[i]!
                        const dy = wpY - by[i]!
                        const d2 = dx * dx * bsy2[i]! + dy * dy * binvSy2[i]! + 0.0026
                        const c = br2[i]! / d2
                        field += c
                        wr += bcr[i]! * c
                        wg += bcg[i]! * c
                        wb += bcb[i]! * c
                    }

                    const offset = (py * gridW + px) * 4
                    if (field <= 0.32 && coilBand <= 0.001) {
                        pixels[offset] = 0
                        pixels[offset + 1] = 0
                        pixels[offset + 2] = 0
                        pixels[offset + 3] = 0
                        continue
                    }

                    const body = smoothstep(0.82, 1.26, field)
                    const invField = 1 / Math.max(field, 0.0001)
                    const baseR = wr * invField
                    const baseG = wg * invField
                    const baseB = wb * invField

                    const warmR = baseR + (0.84 - baseR) * 0.3
                    const warmG = baseG + (0.24 - baseG) * 0.3
                    const warmB = baseB + (0.56 - baseB) * 0.3
                    const coolR = baseR * 0.82
                    const coolG = baseG * 0.94
                    const coolB = baseB * 1.12
                    const litR = clamp01(coolR + (warmR - coolR) * heat)
                    const litG = clamp01(coolG + (warmG - coolG) * heat)
                    const litB = clamp01(coolB + (warmB - coolB) * heat)

                    const thinRim = smoothstep(0.78, 1.08, field) * (1 - smoothstep(1.08, 1.85, field))
                    const coreFill = smoothstep(0.95, 2.4, field)
                    const bodyScale = 0.86 + (1.06 - 0.86) * (coreFill * 0.65) + thinRim * 0.07
                    const bodyUnder = heat * body * (0.28 + 0.24 * coreFill)
                    const waxR = clamp01(litR * bodyScale + 0.16 * bodyUnder)
                    const waxG = clamp01(litG * bodyScale + 0.05 * bodyUnder)
                    const waxB = clamp01(litB * bodyScale + 0.14 * bodyUnder)

                    const lane = laneTable[px]!
                    const waxAlpha = (0.2 + 0.09 * coreFill) * lane * mobileScale
                    const halo = smoothstep(0.32, 0.96, field) * (1 - body) * 0.06
                    const coilGlow = coilBand * coilXFactorTable[px]!

                    const bodyW = body * waxAlpha
                    const haloW = halo * lane * mobileScale
                    const coilW = coilGlow * (0.55 + 0.45 * lane)
                    const totalW = bodyW + haloW + coilW
                    const alpha = Math.min(0.3, Math.max(0, totalW))

                    if (alpha <= 0.001) {
                        pixels[offset] = 0
                        pixels[offset + 1] = 0
                        pixels[offset + 2] = 0
                        pixels[offset + 3] = 0
                        continue
                    }

                    const invTotal = 1 / Math.max(totalW, 0.0001)
                    const outR = clamp01((waxR * bodyW + litR * 0.82 * haloW + coilColRTable[px]! * coilW) * invTotal)
                    const outG = clamp01((waxG * bodyW + litG * 0.82 * haloW + coilColGTable[px]! * coilW) * invTotal)
                    const outB = clamp01((waxB * bodyW + litB * 0.82 * haloW + coilColBTable[px]! * coilW) * invTotal)

                    const dither = hashDither(px + 0.5, gridH - 0.5 - py)
                    const dAlpha = clamp(alpha + dither, 0, 0.3)
                    pixels[offset] = Math.round(clamp01(outR + dither) * 255)
                    pixels[offset + 1] = Math.round(clamp01(outG + dither) * 255)
                    pixels[offset + 2] = Math.round(clamp01(outB + dither) * 255)
                    pixels[offset + 3] = Math.round(dAlpha * 255)
                }
            }
            ctx!.putImageData(imageData, 0, 0)
        },
        dispose() {
            imageData = null
        },
    }
}

const WEBGL_FRAME_INTERVAL_MS = 12
const SOFTWARE_FRAME_INTERVAL_MS = 50
const SLOW_FRAME_THRESHOLD_MS = 28
const SLOW_FRAME_STREAK_LIMIT = 30

// Kept at module scope so route transitions or renderer fallback continue smoothly without resetting phase
let sharedLavaSim: LavaSimState | null = null
function getSharedLavaSim(): LavaSimState {
    sharedLavaSim ??= createPrewarmedLavaState()
    return sharedLavaSim
}

function AmbientLavaCanvas({ enabled }: { enabled: boolean }) {
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const enabledRef = useRef(enabled)
    const loopControlRef = useRef<{ sync: () => void } | null>(null)
    const [rendererMode, setRendererMode] = useState<"webgl" | "2d">("webgl")
    const [ready, setReady] = useState(false)

    enabledRef.current = enabled

    useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || typeof window === "undefined") return
        const sim = getSharedLavaSim()

        let renderer: Renderer | null =
            rendererMode === "webgl" ? createWebGLRenderer(canvas) : createCanvas2DRenderer(canvas)
        if (!renderer) {
            // Once a canvas acquires a WebGL context, getContext("2d") returns null on that same element; remounting with key="2d" gives a fresh canvas
            setReady(false)
            if (rendererMode === "webgl") setRendererMode("2d")
            return
        }

        const minFrameInterval = rendererMode === "2d" ? SOFTWARE_FRAME_INTERVAL_MS : WEBGL_FRAME_INTERVAL_MS
        let contextLost = false
        let raf = 0
        let lastFrame = performance.now()
        let lastDraw = 0
        let qualityScale = 1
        let slowFrameStreak = 0
        let skippedFrame = false

        const measureViewport = () => ({
            width: canvas.clientWidth || document.documentElement.clientWidth || window.innerWidth || 1280,
            height: canvas.clientHeight || document.documentElement.clientHeight || window.innerHeight || 800,
        })

        let resizeRaf = 0
        let lastWidth = 0
        let lastHeight = 0
        let lastQualityScale = 0
        let hasDrawnOnce = false
        const syncSize = (force = false) => {
            if (!renderer || contextLost) return
            const { width, height } = measureViewport()
            if (
                !force &&
                hasDrawnOnce &&
                width === lastWidth &&
                height === lastHeight &&
                qualityScale === lastQualityScale
            ) {
                return
            }
            lastWidth = width
            lastHeight = height
            lastQualityScale = qualityScale
            hasDrawnOnce = true
            renderer.resize(width, height, qualityScale)
            renderer.draw(sim)
            setReady(true)
        }
        const scheduleResize = () => {
            if (resizeRaf) return
            if (typeof window.requestAnimationFrame === "function") {
                resizeRaf = window.requestAnimationFrame(() => {
                    resizeRaf = 0
                    syncSize()
                })
            } else {
                syncSize()
            }
        }
        syncSize(true)
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleResize) : null
        if (observer) observer.observe(canvas)
        else window.addEventListener("resize", scheduleResize)

        const stopLoop = () => {
            if (raf) {
                window.cancelAnimationFrame(raf)
                raf = 0
            }
        }

        const tick = (now: number) => {
            raf = 0
            if (!renderer || contextLost || !enabledRef.current || document.visibilityState === "hidden") return
            if (minFrameInterval > 0 && now - lastDraw < minFrameInterval) {
                skippedFrame = true
                raf = window.requestAnimationFrame(tick)
                return
            }
            const wasThrottled = skippedFrame
            skippedFrame = false
            const frameMs = now - lastFrame
            const dt = Math.min(0.1, Math.max(0, frameMs / 1000))
            lastFrame = now
            lastDraw = now

            if (rendererMode === "webgl" && qualityScale > 0.65 && !wasThrottled) {
                if (frameMs > SLOW_FRAME_THRESHOLD_MS && frameMs < 250) {
                    slowFrameStreak++
                    if (slowFrameStreak >= SLOW_FRAME_STREAK_LIMIT) {
                        slowFrameStreak = 0
                        qualityScale = Math.max(0.6, qualityScale * 0.78)
                        const { width, height } = measureViewport()
                        lastWidth = width
                        lastHeight = height
                        lastQualityScale = qualityScale
                        renderer.resize(width, height, qualityScale)
                    }
                } else {
                    slowFrameStreak = 0
                }
            }

            stepLavaSim(sim, dt)
            renderer.draw(sim)
            raf = window.requestAnimationFrame(tick)
        }

        const startLoop = () => {
            if (!renderer || contextLost || !enabledRef.current || raf || document.visibilityState === "hidden") return
            lastFrame = performance.now()
            lastDraw = 0
            slowFrameStreak = 0
            skippedFrame = false
            raf = window.requestAnimationFrame(tick)
        }

        const syncLoop = () => {
            if (enabledRef.current && !contextLost && document.visibilityState !== "hidden") startLoop()
            else stopLoop()
        }
        loopControlRef.current = { sync: syncLoop }

        const onVisibility = () => syncLoop()
        const onContextLost = (event: Event) => {
            event.preventDefault()
            contextLost = true
            setReady(false)
            stopLoop()
            renderer?.dispose()
            renderer = null
        }
        const onContextRestored = () => {
            contextLost = false
            qualityScale = 1
            slowFrameStreak = 0
            renderer = createWebGLRenderer(canvas)
            if (!renderer) {
                setReady(false)
                setRendererMode("2d")
                return
            }
            syncSize(true)
            syncLoop()
        }

        document.addEventListener("visibilitychange", onVisibility)
        if (rendererMode === "webgl") {
            canvas.addEventListener("webglcontextlost", onContextLost)
            canvas.addEventListener("webglcontextrestored", onContextRestored)
        }
        syncLoop()

        return () => {
            loopControlRef.current = null
            stopLoop()
            if (resizeRaf) window.cancelAnimationFrame(resizeRaf)
            document.removeEventListener("visibilitychange", onVisibility)
            if (observer) observer.disconnect()
            else window.removeEventListener("resize", scheduleResize)
            if (rendererMode === "webgl") {
                canvas.removeEventListener("webglcontextlost", onContextLost)
                canvas.removeEventListener("webglcontextrestored", onContextRestored)
            }
            renderer?.dispose()
        }
    }, [rendererMode])

    useEffect(() => {
        loopControlRef.current?.sync()
    }, [enabled, rendererMode])

    return (
        <>
            <canvas
                key={rendererMode}
                ref={canvasRef}
                className="ambient-lava"
                data-ready={ready ? "1" : undefined}
                aria-hidden="true"
            />
            <div className="ambient-motes" aria-hidden="true">
                <i className="ambient-motes-far" />
                <i className="ambient-motes-near" />
            </div>
        </>
    )
}

function ConnectedAmbientLava() {
    const enabled = useMotionEnabled()
    return <AmbientLavaCanvas enabled={enabled} />
}

/** Full-viewport thermal-buoyancy molten-wax lava lamp + rising cosmic motes behind NeonFlux panels.
 *  Pauses cleanly when Animations are off or the tab is hidden without recompiling shaders */
export function AmbientLava({ enabled }: { enabled?: boolean | undefined }) {
    if (enabled === undefined) {
        return <ConnectedAmbientLava />
    }
    return <AmbientLavaCanvas enabled={enabled} />
}
