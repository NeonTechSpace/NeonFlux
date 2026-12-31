import { enableLongCode } from "../docs/long-code.mjs"
import { directGuide, matchCommands } from "../docs/search.js"
import { wakeConductor } from "./conductor.js"
import { startFalls } from "./falls.js"
import { copyOnClick } from "./copy.js"
import { startDocsCurrent } from "./docs-current.js"
import { isStill, startMotion } from "./motion.js"
import { keepPlace } from "./place.js"
import { layShades } from "./shades.js"

const $ = (id) => document.getElementById(id)
const root = document.documentElement

keepPlace()
startMotion(startDocsCurrent())
wakeConductor()
layShades()
startFalls()

/* ---------- the top bar leaves while reading down and returns on the way back up ---------- */
const bar = $("bar")
let barHidden = root.hasAttribute("data-bar-hidden")
const setBar = (hidden) => {
    const next = Boolean(hidden)
    if (next === barHidden) return
    barHidden = next
    root.toggleAttribute("data-bar-hidden", next)
}

/* ---------- narrow screens: the page list opens from the menu button ---------- */
const menu = $("menu"),
    side = $("side"),
    scrim = $("side-scrim"),
    skip = document.querySelector(".skip"),
    main = $("content"),
    outlineNav = $("outline"),
    foot = document.querySelector(".foot")
const inertTargets = () => [skip, main, outlineNav, foot, ...bar.children].filter((el) => el && el !== menu)
// A phone that reports a hinge always shows the guides on one of its halves
const narrowQuery = matchMedia("(max-width: 619px)"),
    foldQuery = matchMedia("(horizontal-viewport-segments: 2), (vertical-viewport-segments: 2)")
const syncSideInert = () => {
    side.inert = narrowQuery.matches && !foldQuery.matches && !side.classList.contains("open")
}
const setMenu = (open, restoreFocus = false) => {
    const wasOpen = side.classList.contains("open")
    menu.setAttribute("aria-expanded", String(open))
    side.classList.toggle("open", open)
    scrim?.classList.toggle("open", open)
    root.toggleAttribute("data-menu-open", open)
    syncSideInert()
    for (const el of inertTargets()) el.inert = open
    if (open) {
        setBar(false)
        side.getBoundingClientRect()
        const target = side.querySelector("a[aria-current='page']") ?? side.querySelector("a, button")
        target?.focus()
    } else if (wasOpen && restoreFocus) menu.focus()
}
syncSideInert()
menu.addEventListener("click", () => {
    const next = menu.getAttribute("aria-expanded") !== "true"
    setMenu(next, !next)
})
scrim?.addEventListener("click", () => setMenu(false, true))
side.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) setMenu(false)
})
for (const query of [narrowQuery, foldQuery])
    query.addEventListener("change", () => {
        if ((!narrowQuery.matches || foldQuery.matches) && side.classList.contains("open")) setMenu(false)
        syncSideInert()
    })
document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    if (side.classList.contains("open")) {
        event.preventDefault()
        setMenu(false, true)
    }
})
const tableWraps = [...document.querySelectorAll(".prose .table-wrap")]
const tableScrollable = tableWraps.map((wrap) => wrap.hasAttribute("tabindex"))
const readTableScrollable = () => tableWraps.map((wrap) => wrap.scrollWidth > wrap.clientWidth + 1)
const writeTableScrollable = (states) => {
    for (let i = 0; i < tableWraps.length; i++) {
        const scrolls = states[i]
        if (tableScrollable[i] === scrolls) continue
        tableScrollable[i] = scrolls
        if (scrolls) tableWraps[i].tabIndex = 0
        else tableWraps[i].removeAttribute("tabindex")
    }
}
const syncTables = () => {
    if (tableWraps.length === 0) return
    writeTableScrollable(readTableScrollable())
}
/* ---------- command lists narrow to what is typed, and the full list also to who may use it ---------- */
const fits = (row, words) => {
    const text = row.textContent.toLowerCase()
    return words.every((word) => text.includes(word))
}
const wordsOf = (input) => input.value.toLowerCase().split(/\s+/).filter(Boolean)
const noCommand = "No command fits that"
const pageFind = document.querySelector(".cmd-find input")
if (pageFind) {
    const rows = [...document.querySelectorAll(".prose .cmds > li")],
        none = document.querySelector(".prose [data-none]")
    pageFind.addEventListener("input", () => {
        const words = wordsOf(pageFind)
        for (const row of rows) row.hidden = !fits(row, words)
        none.textContent = rows.every((row) => row.hidden) ? noCommand : ""
    })
}
const commandList = document.querySelector("[data-commands]")
if (commandList) {
    const field = commandList.querySelector("input"),
        chips = [...commandList.querySelectorAll(".who-chips button")],
        none = commandList.querySelector("[data-none]"),
        areas = [...commandList.querySelectorAll("section")],
        sections = [...commandList.querySelectorAll("details")]
    let who = ""
    const narrow = () => {
        const words = wordsOf(field)
        let any = false
        for (const section of sections) {
            const title = section.querySelector("h3").textContent.toLowerCase()
            let shown = 0
            for (const row of section.querySelectorAll("li")) {
                row.hidden =
                    (who && row.dataset.who !== who) ||
                    !(fits(row, words) || (words.length && words.every((w) => title.includes(w))))
                if (!row.hidden) shown++
            }
            section.hidden = shown === 0
            section.open = shown > 0 && Boolean(who || words.length)
            any ||= shown > 0
        }
        for (const area of areas) area.hidden = !area.querySelector("details:not([hidden])")
        none.textContent = any ? "" : noCommand
        scheduleMeasure()
    }
    const choose = (value) => {
        who = value
        for (const chip of chips) chip.setAttribute("aria-pressed", String(chip.value === who))
        narrow()
    }
    field.addEventListener("input", narrow)
    for (const chip of chips) chip.addEventListener("click", () => choose(chip.value === who ? "" : chip.value))
    // The start page links straight to one group, such as #everyone
    const fromAddress = () => {
        const asked = location.hash.slice(1)
        if (chips.some((chip) => chip.value === asked)) choose(asked)
    }
    addEventListener("hashchange", fromAddress)
    queueMicrotask(fromAddress)
}

/* ---------- version menu closes on outside click or Escape, and moves with arrow keys ---------- */
const ver = $("ver")
if (ver) {
    const verSummary = ver.querySelector("summary")
    const verLinks = [...ver.querySelectorAll("nav a")]
    ver.addEventListener("toggle", () => {
        if (ver.open) setBar(false)
    })
    document.addEventListener("click", (event) => {
        if (ver.open && event.target instanceof Node && !ver.contains(event.target)) ver.open = false
    })
    ver.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && ver.open) {
            event.preventDefault()
            ver.open = false
            verSummary?.focus()
            return
        }
        if (verLinks.length === 0) return
        if (event.target === verSummary && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault()
            ver.open = true
            verLinks[event.key === "ArrowDown" ? 0 : verLinks.length - 1].focus()
            return
        }
        const at = verLinks.indexOf(document.activeElement)
        if (at < 0) return
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: verLinks.length - 1 }[event.key]
        if (to === undefined) return
        event.preventDefault()
        verLinks[(to + verLinks.length) % verLinks.length].focus()
    })
}

const findKey = $("find-key")
if (findKey && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
    findKey.textContent = "Cmd K"
}

/* ---------- dashboard or chat: Picked once, every guide opens that way ---------- */
const wayChoices = [...document.querySelectorAll(".ways-to input")]
if (wayChoices.length) {
    const pick = (value) => {
        for (const choice of wayChoices) if (choice.value === value) choice.checked = true
    }
    try {
        pick(localStorage.getItem("nf.way"))
    } catch {
        // Storage is blocked, the page opens with the first way
    }
    for (const choice of wayChoices)
        choice.addEventListener("change", () => {
            // Every choice on the page moves along, and the one that was pressed stays under the pointer
            keepInPlace(choice, () => pick(choice.value))
            scheduleMeasure()
            try {
                localStorage.setItem("nf.way", choice.value)
            } catch {
                // The choice lasts for this page
            }
        })
}

/* ---------- the hosting plan: It keeps what was picked, and its guides lead back to it ---------- */
const plan = $("install"),
    planBack = document.querySelector(".plan-back")
if (plan || planBack) {
    let kept = null
    try {
        kept = JSON.parse(localStorage.getItem("nf.plan"))
    } catch {
        // Storage is blocked or holds something else, so there is no plan
    }
    if (plan) {
        const routes = [...plan.querySelectorAll('[name="route"]')],
            web = $("include-web")
        for (const route of routes) if (route.id === kept?.route) route.checked = true
        web.checked ||= kept?.web === true
        plan.addEventListener("change", () => {
            try {
                const route = routes.find((choice) => choice.checked)?.id
                localStorage.setItem("nf.plan", JSON.stringify({ route, web: web.checked }))
            } catch {
                // The choice lasts for this page
            }
        })
    }
    if (planBack) planBack.hidden = !kept || !planBack.dataset.plan.split(" ").includes(kept.route)
}

/* ---------- a command in a step is copied with one press ---------- */
for (const code of document.querySelectorAll(".prose ol code")) {
    if (!/^[!@]/.test(code.textContent) || code.closest("a")) continue
    const take = document.createElement("button")
    take.type = "button"
    take.className = "takes"
    take.title = "Copy"
    // With the places where it may wrap
    take.append(...code.cloneNode(true).childNodes)
    copyOnClick(take, code.textContent, take, (word) => {
        if (word) take.dataset.said = word
        else delete take.dataset.said
    })
    code.replaceWith(take)
}

/* ---------- code blocks can be copied, and long ones open on request ---------- */
for (const pre of document.querySelectorAll(".prose pre")) {
    const code = pre.textContent ?? ""
    const more = pre.nextElementSibling?.matches(".code-more") ? pre.nextElementSibling : null
    const button = document.createElement("button")
    button.type = "button"
    button.className = "copy"
    button.textContent = "Copy"
    copyOnClick(button, code, pre, (word) => {
        button.textContent = word ?? "Copy"
        if (word === "Copied") button.dataset.state = "copied"
        else delete button.dataset.state
    })
    const wrap = document.createElement("div")
    wrap.className = "code"
    pre.replaceWith(wrap)
    wrap.append(pre, button)
    if (more) {
        const rest = pre.querySelector(".code-rest")
        if (!rest) continue
        enableLongCode(rest, more)
        wrap.append(more)
    }
}

/* ---------- scroll: top bar visibility and outline tracking share one rAF with cached layout metrics ---------- */
const outline = $("outline")
const outlineLinks = outline
    ? new Map([...outline.querySelectorAll("a")].map((link) => [decodeURIComponent(link.hash.slice(1)), link]))
    : new Map()
const headings = [...outlineLinks.keys()].flatMap((id) => $(id) ?? [])
let barHeight = 0
let maxScrollY = 0
let headingTops = []
let lastCurrentId = null
let lastY = scrollY
let scrollFrame = 0
let measureFrame = 0

const findActiveHeadingId = (y) => {
    if (headings.length === 0) return null
    if (y > 0 && y >= maxScrollY - 2) return headings[headings.length - 1].id
    const threshold = y + 140
    for (let i = headingTops.length - 1; i >= 0; i--) {
        if (headingTops[i] < threshold) return headings[i].id
    }
    return headings[0].id
}
const writeActiveHeading = (nextId) => {
    if (nextId === lastCurrentId) return
    if (lastCurrentId !== null) outlineLinks.get(lastCurrentId)?.removeAttribute("aria-current")
    if (nextId !== null) outlineLinks.get(nextId)?.setAttribute("aria-current", "true")
    lastCurrentId = nextId
}
const measureScrollMetrics = () => {
    const y = scrollY
    barHeight = bar.offsetHeight
    if (headings.length > 0) {
        maxScrollY = Math.max(0, root.scrollHeight - innerHeight)
        headingTops = headings.map((heading) => heading.getBoundingClientRect().top + y)
        writeActiveHeading(findActiveHeadingId(y))
    }
}
const scheduleMeasure = () => {
    measureFrame ||= requestAnimationFrame(() => {
        measureFrame = 0
        measureScrollMetrics()
    })
}

// Batch all startup layout reads after DOM setup (pre wrapping, shortcut label) before writing attributes
{
    const tableStates = tableWraps.length > 0 ? readTableScrollable() : null
    const y = scrollY
    barHeight = bar.offsetHeight
    let initialHeadingId = null
    if (headings.length > 0) {
        maxScrollY = Math.max(0, root.scrollHeight - innerHeight)
        headingTops = headings.map((heading) => heading.getBoundingClientRect().top + y)
        initialHeadingId = findActiveHeadingId(y)
    }
    if (tableStates) writeTableScrollable(tableStates)
    if (initialHeadingId !== null) writeActiveHeading(initialHeadingId)
}

if (tableWraps.length > 0) {
    if (typeof ResizeObserver === "function") {
        const tableObserver = new ResizeObserver(syncTables)
        for (const wrap of tableWraps) {
            tableObserver.observe(wrap)
            if (wrap.firstElementChild) tableObserver.observe(wrap.firstElementChild)
        }
    } else {
        window.addEventListener("resize", syncTables, { passive: true })
    }
}
if (typeof ResizeObserver === "function") {
    const layoutObserver = new ResizeObserver(measureScrollMetrics)
    layoutObserver.observe(bar)
    if (headings.length > 0 && main) layoutObserver.observe(main)
}
window.addEventListener("resize", scheduleMeasure, { passive: true })
document.fonts?.ready.then(scheduleMeasure).catch(() => {})

window.addEventListener(
    "scroll",
    () => {
        scrollFrame ||= requestAnimationFrame(() => {
            scrollFrame = 0
            // Read phase
            const y = scrollY
            const menuOpen = side.classList.contains("open")
            const verOpen = Boolean(ver?.open)
            const barFocused = bar.contains(document.activeElement)
            let nextBarHidden = barHidden
            if (y < barHeight * 2 || y < lastY - 4) nextBarHidden = false
            else if (y > lastY + 4 && !menuOpen && !verOpen && !barFocused) nextBarHidden = true
            if (Math.abs(y - lastY) > 4) lastY = y
            const nextHeadingId = headings.length > 0 ? findActiveHeadingId(y) : lastCurrentId
            // Write phase
            if (nextBarHidden !== barHidden) setBar(nextBarHidden)
            if (nextHeadingId !== lastCurrentId) writeActiveHeading(nextHeadingId)
        })
    },
    { passive: true },
)
bar.addEventListener("focusin", () => setBar(false))

if (outline) {
    let outlineTimer = 0
    let activeSettle = null
    outline.addEventListener("click", (event) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null
        if (!link || isStill()) return
        clearTimeout(outlineTimer)
        if (activeSettle) window.removeEventListener("scrollend", activeSettle)
        // Set for this one move, so arriving at a heading from another page never scrolls slowly into place
        root.style.scrollBehavior = "smooth"
        const settle = () => {
            clearTimeout(outlineTimer)
            outlineTimer = 0
            if (activeSettle === settle) activeSettle = null
            window.removeEventListener("scrollend", settle)
            root.style.scrollBehavior = ""
        }
        activeSettle = settle
        window.addEventListener("scrollend", settle, { once: true })
        outlineTimer = setTimeout(settle, 1500)
    })
}

const setCodeOpen = (frame, open) => {
    const rest = frame.querySelector(".code-rest"),
        more = frame.querySelector(".code-more")
    if (open) rest.removeAttribute("hidden")
    else rest.setAttribute("hidden", "until-found")
    more.setAttribute("aria-expanded", String(open))
    more.textContent = open ? more.dataset.hide : more.dataset.show
}
// Closing pulls the button up, so the page follows to keep it where the reader's pointer is
const keepInPlace = (anchor, change) => {
    const before = anchor.getBoundingClientRect().top
    change()
    window.scrollBy({ top: anchor.getBoundingClientRect().top - before, behavior: "instant" })
}
const slidingCodes = new WeakSet()
const slideCode = (frame, more, open) => {
    if (slidingCodes.has(frame)) return
    if (isStill()) {
        keepInPlace(more, () => setCodeOpen(frame, open))
        measureScrollMetrics()
        return
    }
    if (open) setCodeOpen(frame, true)
    const rest = frame.querySelector(".code-rest")
    const height = rest.offsetHeight
    let top = open ? 0 : more.getBoundingClientRect().top
    const motion = rest.animate(
        { height: open ? ["0px", `${height}px`] : [`${height}px`, "0px"], overflow: ["clip", "clip"] },
        { duration: Math.min(700, 280 + height / 5), easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" },
    )
    slidingCodes.add(frame)
    if (!open) {
        more.setAttribute("aria-expanded", "false")
        const follow = () => {
            if (motion.playState !== "running") return
            const now = more.getBoundingClientRect().top
            if (now !== top) {
                const beforeY = scrollY
                window.scrollBy({ top: now - top, behavior: "instant" })
                top = now - (scrollY - beforeY)
            }
            requestAnimationFrame(follow)
        }
        requestAnimationFrame(follow)
    }
    motion.finished
        .catch(() => {})
        .then(() => {
            slidingCodes.delete(frame)
            if (open) motion.cancel()
            else
                keepInPlace(more, () => {
                    setCodeOpen(frame, false)
                    motion.cancel()
                })
            measureScrollMetrics()
        })
        .catch(() => {})
}
document.addEventListener("click", (event) => {
    const more = event.target instanceof Element ? event.target.closest(".code-more") : null
    if (more) slideCode(more.closest(".code"), more, more.getAttribute("aria-expanded") !== "true")
})
// The browser's own find opened the hidden part to show a match
document.addEventListener("beforematch", (event) => {
    const frame = event.target.closest?.(".code")
    if (frame?.querySelector(".code-more")) {
        setCodeOpen(frame, true)
        scheduleMeasure()
    }
})

/* ---------- search, within the version being read ---------- */
const dialog = $("search"),
    searchForm = $("search-form"),
    input = $("q"),
    hits = $("hits"),
    state = $("state"),
    version = document.body.dataset.version,
    noSearch = "Search could not load right now. Reload the page and try again"
let engine,
    activeHit = -1,
    lastPx = NaN,
    lastPy = NaN,
    keyboardNavUntil = 0,
    cachedHitLinks = []
const setActiveHit = (index, scroll = true) => {
    const list = cachedHitLinks
    input.setAttribute("aria-expanded", String(list.length > 0))
    for (const link of list) {
        delete link.dataset.active
        link.setAttribute("aria-selected", "false")
    }
    if (list.length === 0 || index < 0) {
        activeHit = -1
        input.removeAttribute("aria-activedescendant")
        return
    }
    activeHit = ((index % list.length) + list.length) % list.length
    const chosen = list[activeHit]
    chosen.dataset.active = "true"
    chosen.setAttribute("aria-selected", "true")
    input.setAttribute("aria-activedescendant", chosen.id)
    if (scroll) {
        keyboardNavUntil = performance.now() + 250
        chosen.scrollIntoView({ block: "nearest" })
    }
}
const loadEngine = () => {
    // A runtime address, so the bundler leaves it alone. The search index exists only in the built site
    const path = "/pagefind/pagefind.js"
    engine ??= import(/* @vite-ignore */ path)
        .then(async (api) => {
            await api.init()
            return api
        })
        .catch((error) => {
            engine = null
            throw error
        })
    return engine
}
let searchReturn = null
const openSearch = () => {
    if (dialog.open) {
        input.select()
        return
    }
    const fromDrawer = side.classList.contains("open")
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    searchReturn = fromDrawer ? ($("find") ?? menu) : active && active !== document.body ? active : $("find")
    if (fromDrawer) setMenu(false)
    dialog.showModal()
    input.select()
    if (!input.value.trim()) showStart()
    void loadCommands()
    loadEngine().catch(() => (state.textContent = noSearch))
}
$("find").addEventListener("click", openSearch)
document.addEventListener("keydown", (event) => {
    const typing = event.target instanceof HTMLElement && event.target.matches("input,textarea,select")
    if ((event.key === "/" && !typing) || (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey))) {
        event.preventDefault()
        openSearch()
    }
})
dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close()
})
dialog.addEventListener("close", () => {
    pendingEnter = false
    const target = searchReturn
    searchReturn = null
    const active = document.activeElement
    if (target && (!active || active === document.body || active.closest?.("dialog, [inert]"))) {
        target.focus()
    }
})
searchForm?.addEventListener("submit", (event) => {
    if (event.submitter?.type !== "submit") event.preventDefault()
})
const handleSearchKey = (event) => {
    // A search box's first Escape only clears its text, and one press should close the dialog
    if (event.key === "Escape") {
        event.preventDefault()
        dialog.close()
        return
    }
    const list = cachedHitLinks
    if (event.key === "Enter") {
        if (event.target instanceof Element && event.target.closest("button")) return
        event.preventDefault()
        const focusedLink = event.target instanceof Element ? event.target.closest("#hits a") : null
        if (focusedLink) {
            focusedLink.click()
            return
        }
        const current = input.value.trim()
        if (!current) return
        if (current !== renderedQuery) {
            pendingEnter = true
            return
        }
        if (list.length === 0) return
        const target = list[activeHit >= 0 ? activeHit : 0]
        if (target) target.click()
        return
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        pendingEnter = false
    }
    if (list.length === 0) return
    const inHits = event.target instanceof Node && hits.contains(event.target)
    if (event.key === "ArrowDown") {
        event.preventDefault()
        setActiveHit(activeHit < 0 ? 0 : activeHit + 1)
        if (inHits) list[activeHit]?.focus({ preventScroll: true })
    } else if (event.key === "ArrowUp") {
        event.preventDefault()
        setActiveHit(activeHit < 0 ? list.length - 1 : activeHit - 1)
        if (inHits) list[activeHit]?.focus({ preventScroll: true })
    } else if (event.key === "Home" && (inHits || input.value === "")) {
        event.preventDefault()
        setActiveHit(0)
        if (inHits) list[activeHit]?.focus({ preventScroll: true })
    } else if (event.key === "End" && (inHits || input.value === "")) {
        event.preventDefault()
        setActiveHit(list.length - 1)
        if (inHits) list[activeHit]?.focus({ preventScroll: true })
    }
}
input.addEventListener("keydown", handleSearchKey)
hits.addEventListener("keydown", handleSearchKey)
hits.addEventListener("focusin", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null
    if (!link) return
    const index = cachedHitLinks.indexOf(link)
    if (index >= 0 && index !== activeHit) setActiveHit(index, false)
})
hits.addEventListener(
    "pointermove",
    (event) => {
        const moved = event.clientX !== lastPx || event.clientY !== lastPy
        lastPx = event.clientX
        lastPy = event.clientY
        if (!moved || performance.now() < keyboardNavUntil) return
        const link = event.target instanceof Element ? event.target.closest("a") : null
        if (!link) return
        const index = cachedHitLinks.indexOf(link)
        if (index >= 0 && index !== activeHit) setActiveHit(index, false)
    },
    { passive: true },
)
const guides = [...side.querySelectorAll("nav a[href]")].map((link) => {
    const group = link.closest("details")
    return {
        url: link.pathname,
        slug: link.pathname.split("/").filter(Boolean).at(-1),
        title: link.textContent.trim(),
        style: group?.getAttribute("style") ?? "",
        area: group?.querySelector("summary").textContent.trim() ?? "",
    }
})
const guideAt = (path) => guides.find((guide) => guide.url === path)
let commandRows = null
// The command list is only fetched once someone searches, and again after it could not load
const loadCommands = () =>
    (commandRows ??= fetch("/docs/commands.json")
        .then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error("No command list"))))
        .catch(() => {
            commandRows = null
            return []
        }))
let latest = 0
let renderedQuery = ""
let pendingEnter = false
const showHits = (list) => {
    cachedHitLinks = list.map(({ href, title, command, text, html, note, style }, index) => {
        const link = document.createElement("a"),
            name = document.createElement("strong")
        link.id = `hit-${index}`
        link.setAttribute("role", "option")
        link.href = href
        if (style) link.setAttribute("style", style)
        if (command) {
            const code = document.createElement("code")
            code.textContent = command
            name.append(code)
        } else name.textContent = title
        link.append(name)
        if (note) {
            const side = document.createElement("em")
            side.textContent = note
            link.append(side)
        }
        if (text || html) {
            const more = document.createElement("span")
            // Pagefind escapes the page's text and marks the matching words itself
            if (html) more.innerHTML = html
            else more.textContent = text
            link.append(more)
        }
        return link
    })
    hits.replaceChildren(
        ...cachedHitLinks.map((link) => {
            const item = document.createElement("li")
            item.setAttribute("role", "presentation")
            item.append(link)
            return item
        }),
    )
    setActiveHit(list.length > 0 ? 0 : -1, false)
}
// Before anything is typed, the box offers the pages people open most
const showStart = () => {
    renderedQuery = ""
    pendingEnter = false
    state.textContent = ""
    showHits(
        ["first-steps", "commands", "moderation", "welcome", "tickets", "overview"].flatMap((slug) => {
            const guide = guides.find((item) => item.slug === slug)
            return guide ? [{ href: guide.url, title: guide.title, note: guide.area, style: guide.style }] : []
        }),
    )
}
const pageHit = (data) => {
    const path = new URL(data.url, location.href).pathname,
        guide = guideAt(path)
    // The part of the page with the most matches is where the answer is
    const part = (data.sub_results ?? [])
        .filter((item) => item.url.includes("#"))
        .toSorted((a, b) => (b.locations?.length ?? 0) - (a.locations?.length ?? 0))[0]
    const title = guide?.title ?? data.meta.title ?? data.url
    return {
        href: part?.url ?? data.url,
        path,
        title: part && part.title !== title ? `${title}: ${part.title}` : title,
        html: part?.excerpt ?? data.excerpt,
        note: guide?.area ?? "",
        style: guide?.style ?? "",
    }
}
/** The pages whose text fits, as { pages, count }, or undefined once something newer was typed */
const searchPages = async (trimmed, words, turn) => {
    const api = await loadEngine()
    const found = await api.debouncedSearch(trimmed.replace(/^!/, ""), { filters: { version } }, 120)
    if (!found || turn !== latest) return
    let results = found.results.slice(0, 8)
    // Few pages hold every word of a longer question, so its single words get a say too
    if (results.length < 4 && words.length > 1) {
        const more = await Promise.all(words.map((word) => api.search(word, { filters: { version } })))
        const known = new Set(results.map((result) => result.id))
        for (const result of more.flatMap((one) => one.results.slice(0, 3))) {
            if (known.has(result.id)) continue
            known.add(result.id)
            results = [...results, result]
        }
    }
    const data = await Promise.all(results.map((result) => result.data()))
    return { pages: data.map(pageHit), count: found.results.length }
}
const showResults = async (query) => {
    const turn = ++latest
    const trimmed = query.trim()
    if (!trimmed) return showStart()
    const words = trimmed.split(/\s+/).filter((word) => word.length > 3)
    let failed = false
    const [found, rows] = await Promise.all([
        searchPages(trimmed, words, turn).catch(() => {
            failed = true
            return { pages: [], count: 0 }
        }),
        loadCommands(),
    ])
    if (!found || turn !== latest) return
    const { pages, count } = found
    const direct =
        directGuide(trimmed, guides) ??
        (count < 4 ? words.map((word) => directGuide(word, guides)).find(Boolean) : undefined)
    if (direct) {
        const at = pages.findIndex((hit) => hit.path === direct.url)
        const known = at >= 0 ? pages.splice(at, 1)[0] : { html: "" }
        pages.unshift({ ...known, href: direct.url, title: direct.title, note: direct.area, style: direct.style })
    }
    const asCommand = trimmed.startsWith("!")
    const commands = matchCommands(trimmed, rows, asCommand ? 6 : 3).map(([command, does, who, href]) => ({
        href,
        command,
        text: does,
        note: who,
        style: guideAt(href)?.style ?? "",
    }))
    renderedQuery = trimmed
    const list = asCommand
        ? [...commands, ...pages.slice(0, 4)]
        : [...pages.slice(0, 1), ...commands, ...pages.slice(1, 7)]
    if (failed)
        state.textContent = list.length
            ? "Only guide names and commands show, since the full search could not load"
            : noSearch
    else state.textContent = list.length ? "" : `Nothing found for "${trimmed}"`
    showHits(list)
    if (pendingEnter) {
        pendingEnter = false
        if (dialog.open) cachedHitLinks[0]?.click()
    }
}
input.addEventListener("input", () => {
    pendingEnter = false
    void showResults(input.value)
})
