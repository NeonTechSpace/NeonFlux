// The top bar, the features menu and the animations switch, shared by the homepage and the feature pages
import { wakeConductor } from "./conductor.js"

const $ = (id) => document.getElementById(id)
const root = document.documentElement

export const isStill = () => root.hasAttribute("data-still")

/**
 * The first rounded box with a gradient makes Chrome compile a program for it, which holds the screen still for about 150 ms. That would hit
 * the first scroll, so one too small and pale to see is drawn while the page still starts. With opacity it would be another program
 */
function drawAhead() {
    const box = document.createElement("div")
    box.setAttribute("aria-hidden", "true")
    box.style.cssText =
        "position:fixed;left:0;bottom:0;width:4px;height:4px;border-radius:1px;pointer-events:none;background:linear-gradient(150deg,#201e5c03,#0d0d2603 52%)"
    document.body.append(box)
    setTimeout(() => box.remove(), 2000)
}

/**
 * `covers` says whether the page's own picture still fills the space under the bar, and `onMotion` runs after the
 * animations switch changed
 */
export function startSite({ covers = (y) => y <= 10, onMotion } = {}) {
    drawAhead()
    const top = $("top"),
        button = $("fmb"),
        panel = $("fmp"),
        shade = $("fms"),
        motion = $("tog")

    /* ---------- the bar leaves while reading down and returns on the way up ---------- */
    let lastY = scrollY,
        frame = 0
    const menuOpen = () => button.getAttribute("aria-expanded") === "true"
    const syncBar = () => {
        frame = 0
        const y = scrollY,
            covered = covers(y)
        top.toggleAttribute("data-over", menuOpen() || !covered)
        if (covered || menuOpen() || y < lastY - 6) top.classList.remove("hide")
        else if (y > lastY + 6 && !top.contains(document.activeElement)) top.classList.add("hide")
        if (Math.abs(y - lastY) > 6) lastY = y
    }
    const queueBar = () => {
        frame ||= requestAnimationFrame(syncBar)
    }
    addEventListener("scroll", queueBar, { passive: true })
    top.addEventListener("focusin", () => top.classList.remove("hide"))

    /* ---------- the features menu ---------- */
    // Pointing at the menu opens it. A click right after that is a reflex and keeps it open instead of closing it again
    const REFLEX_MS = 800
    const hovers = matchMedia("(hover: hover) and (pointer: fine)")
    let byPointer = false,
        openedAt = -Infinity,
        opening = 0,
        closing = 0
    const setMenu = (open, giveFocusBack = false) => {
        clearTimeout(opening)
        clearTimeout(closing)
        if (!open) byPointer = false
        if (open === menuOpen()) return
        panel.hidden = !open
        button.setAttribute("aria-expanded", String(open))
        shade.classList.toggle("on", open)
        syncBar()
        if (giveFocusBack) button.focus()
    }
    const enter = (event) => {
        if (event.pointerType === "touch" || !hovers.matches) return
        clearTimeout(closing)
        if (menuOpen()) return
        clearTimeout(opening)
        opening = setTimeout(() => {
            setMenu(true)
            byPointer = true
            openedAt = performance.now()
        }, 110)
    }
    const leave = (event) => {
        if (event.pointerType === "touch") return
        clearTimeout(opening)
        if (!byPointer || !menuOpen()) return
        clearTimeout(closing)
        closing = setTimeout(() => {
            if (!panel.contains(document.activeElement)) setMenu(false)
        }, 220)
    }
    for (const part of [button, panel]) {
        part.addEventListener("pointerenter", enter)
        part.addEventListener("pointerleave", leave)
    }
    button.addEventListener("click", () => {
        if (menuOpen() && byPointer && performance.now() - openedAt <= REFLEX_MS) {
            // From here on only another click, Escape or a click outside closes it
            clearTimeout(closing)
            byPointer = false
        } else setMenu(!menuOpen())
    })
    shade.addEventListener("pointerdown", () => setMenu(false))
    panel.addEventListener("click", (event) => {
        if (event.target.closest("a")) setMenu(false)
    })
    top.addEventListener("focusout", (event) => {
        if (menuOpen() && event.relatedTarget && !top.contains(event.relatedTarget)) setMenu(false)
    })
    addEventListener(
        "wheel",
        (event) => {
            if (menuOpen() && !event.target.closest?.(".fmp")) setMenu(false)
        },
        { passive: true },
    )
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && menuOpen()) {
            event.preventDefault()
            setMenu(false, true)
        }
        const links = [...panel.querySelectorAll("a")]
        if (event.target === button && event.key === "ArrowDown") {
            event.preventDefault()
            setMenu(true)
            links[0].focus()
            return
        }
        const at = links.indexOf(document.activeElement)
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[event.key]
        if (at < 0 || to === undefined) return
        event.preventDefault()
        links[(to + links.length) % links.length].focus()
    })

    /* ---------- the animations switch, one choice remembered for the whole site ---------- */
    const showMotion = () => motion.setAttribute("aria-checked", String(!isStill()))
    showMotion()
    motion.addEventListener("click", () => {
        const still = !isStill()
        root.toggleAttribute("data-still", still)
        try {
            localStorage.setItem("nf.motion", still ? "off" : "on")
        } catch {
            // Storage is blocked, the choice lasts for this page
        }
        showMotion()
        onMotion?.()
    })

    /* ---------- the picked object travels to its own page ---------- */
    document.addEventListener("click", (event) => {
        const picture = event.target.closest?.('a[href^="/features/"]')?.querySelector("img")
        if (!picture || isStill()) return
        for (const old of document.querySelectorAll(".f-art")) old.style.viewTransitionName = "none"
        picture.style.viewTransitionName = "object"
    })
    // Another page may have changed the switch before the browser's page cache brought this one back
    addEventListener("pageshow", (event) => event.persisted && showMotion())
    syncBar()
    wakeConductor()
    return { syncBar, showMotion, menuOpen }
}
