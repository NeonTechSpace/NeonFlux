const $ = (id) => document.getElementById(id)
const root = document.documentElement
const still = () => root.hasAttribute("data-still")

/* ---------- the same animations switch as the homepage, and the same remembered choice ---------- */
const tog = $("tog")
tog.setAttribute("aria-checked", String(!still()))
tog.addEventListener("click", () => {
    const off = !still()
    root.toggleAttribute("data-still", off)
    tog.setAttribute("aria-checked", String(!off))
    try {
        localStorage.setItem("nf.motion", off ? "off" : "on")
    } catch {
        // Storage is blocked, the choice lasts for this page
    }
})

/* ---------- the top bar leaves while reading down and returns on the way back up ---------- */
const bar = $("bar")
const setBar = (hidden) => root.toggleAttribute("data-bar-hidden", hidden)

/* ---------- narrow screens: the page list opens from the menu button ---------- */
const menu = $("menu"),
    side = $("side"),
    scrim = $("side-scrim"),
    skip = document.querySelector(".skip"),
    main = $("content"),
    outlineNav = $("outline"),
    foot = document.querySelector(".foot")
const inertTargets = () => [skip, main, outlineNav, foot, ...bar.children].filter((el) => el && el !== menu)
const narrowQuery = matchMedia("(max-width: 900px)")
const syncSideInert = () => {
    side.inert = narrowQuery.matches && !side.classList.contains("open")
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
        const target =
            side.querySelector("[role=tab][aria-selected='true']") ??
            side.querySelector("a[aria-current='page']") ??
            side.querySelector("a, button")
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
narrowQuery.addEventListener("change", (event) => {
    if (!event.matches && side.classList.contains("open")) setMenu(false)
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
const syncTables = () => {
    for (const wrap of tableWraps) {
        const scrolls = wrap.scrollWidth > wrap.clientWidth + 1
        if (scrolls) wrap.tabIndex = 0
        else wrap.removeAttribute("tabindex")
    }
}
if (tableWraps.length > 0) {
    syncTables()
    window.addEventListener("resize", syncTables, { passive: true })
    if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(syncTables)
        for (const wrap of tableWraps) {
            observer.observe(wrap)
            if (wrap.firstElementChild) observer.observe(wrap.firstElementChild)
        }
    }
}
const scrollBox = $("scroll")
window.addEventListener("pagehide", () => {
    try {
        sessionStorage.setItem("nf.side", String(scrollBox.scrollTop))
        sessionStorage.setItem("nf.part", side.querySelector(".parts").dataset.at)
    } catch {
        // Storage is blocked, the list starts at its top
    }
})

/* ---------- the two parts of the docs. Arrow keys move between the tabs ---------- */
const partsBar = side.querySelector(".parts")
const tabs = [...partsBar.querySelectorAll("[role=tab]")]
requestAnimationFrame(() => {
    // Docs home belongs to both parts, so it keeps the one the reader came from
    let savedPart = null
    try {
        savedPart = sessionStorage.getItem("nf.part")
    } catch {}
    const part = savedPart !== null ? tabs[Number(savedPart)] : null
    if (part && side.querySelector(".course .home-row[aria-current]")) {
        for (const other of tabs) {
            const selected = other === part
            other.setAttribute("aria-selected", String(selected))
            other.tabIndex = selected ? 0 : -1
            $(other.getAttribute("aria-controls")).hidden = !selected
        }
        partsBar.dataset.at = String(tabs.indexOf(part))
    }
    try {
        scrollBox.scrollTop = Number(sessionStorage.getItem("nf.side")) || 0
    } catch {}
    const here = scrollBox.querySelector(".course:not([hidden]) [aria-current=page]")
    if (!here) return
    const top = here.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top
    if (top < 40 || top > scrollBox.clientHeight - 60) scrollBox.scrollTop += top - scrollBox.clientHeight / 2
})
const choosePart = (tab) => {
    for (const other of tabs) {
        const selected = other === tab
        other.setAttribute("aria-selected", String(selected))
        other.tabIndex = selected ? 0 : -1
        const panel = $(other.getAttribute("aria-controls"))
        panel.hidden = !selected
        if (selected) {
            panel.removeAttribute("data-switched")
            panel.getBoundingClientRect()
            panel.setAttribute("data-switched", "")
        }
    }
    partsBar.dataset.at = String(tabs.indexOf(tab))
    scrollBox.scrollTop = 0
}
for (const tab of tabs) {
    tab.addEventListener("click", () => choosePart(tab))
    tab.addEventListener("keydown", (event) => {
        const at = tabs.indexOf(tab)
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[event.key]
        if (to === undefined) return
        event.preventDefault()
        const next = tabs[(to + tabs.length) % tabs.length]
        next.focus()
        choosePart(next)
    })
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

let lastY = scrollY,
    barFrame = 0
window.addEventListener(
    "scroll",
    () => {
        barFrame ||= requestAnimationFrame(() => {
            barFrame = 0
            const y = scrollY
            if (y < bar.offsetHeight * 2 || y < lastY - 4) setBar(false)
            else if (
                y > lastY + 4 &&
                !side.classList.contains("open") &&
                !ver?.open &&
                !bar.contains(document.activeElement)
            )
                setBar(true)
            if (Math.abs(y - lastY) > 4) lastY = y
        })
    },
    { passive: true },
)
bar.addEventListener("focusin", () => setBar(false))

/* ---------- code blocks can be copied, and long ones open on request ---------- */
for (const pre of document.querySelectorAll(".prose pre")) {
    const code = pre.textContent ?? ""
    const more = pre.nextElementSibling?.matches(".code-more") ? pre.nextElementSibling : null
    const button = document.createElement("button")
    button.type = "button"
    button.className = "copy"
    button.textContent = "Copy"
    let copyTimer = 0
    button.addEventListener("click", () => {
        clearTimeout(copyTimer)
        navigator.clipboard
            .writeText(code)
            .then(() => {
                button.textContent = "Copied"
                button.dataset.state = "copied"
            })
            .catch(() => {
                button.textContent = "Select it"
                button.dataset.state = "error"
            })
            .finally(() => {
                copyTimer = setTimeout(() => {
                    button.textContent = "Copy"
                    delete button.dataset.state
                }, 1500)
            })
    })
    const wrap = document.createElement("div")
    wrap.className = "code"
    pre.replaceWith(wrap)
    wrap.append(pre, button)
    if (more) wrap.append(more)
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
    if (still()) {
        keepInPlace(more, () => setCodeOpen(frame, open))
        return
    }
    if (open) setCodeOpen(frame, true)
    const rest = frame.querySelector(".code-rest")
    const height = rest.offsetHeight
    const motion = rest.animate(
        { height: open ? ["0px", `${height}px`] : [`${height}px`, "0px"], overflow: ["clip", "clip"] },
        { duration: Math.min(700, 280 + height / 5), easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" },
    )
    slidingCodes.add(frame)
    if (!open) more.setAttribute("aria-expanded", "false")
    let top = more.getBoundingClientRect().top
    const follow = () => {
        if (open || motion.playState !== "running") return
        const now = more.getBoundingClientRect().top
        if (now !== top) window.scrollBy({ top: now - top, behavior: "instant" })
        top = more.getBoundingClientRect().top
        requestAnimationFrame(follow)
    }
    requestAnimationFrame(follow)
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
    if (frame?.querySelector(".code-more")) setCodeOpen(frame, true)
})

/* ---------- the outline follows the heading being read, and glides to the one chosen ---------- */
const outline = $("outline")
if (outline) {
    const links = new Map(
        [...outline.querySelectorAll("a")].map((link) => [decodeURIComponent(link.hash.slice(1)), link]),
    )
    const headings = [...links.keys()].flatMap((id) => $(id) ?? [])
    const mark = () => {
        const passed = headings.filter((heading) => heading.getBoundingClientRect().top < 140)
        const atEnd = scrollY > 0 && scrollY + innerHeight >= root.scrollHeight - 2
        const current = atEnd ? headings.at(-1) : (passed.at(-1) ?? headings[0])
        for (const [id, link] of links) {
            if (id === current?.id) link.setAttribute("aria-current", "true")
            else link.removeAttribute("aria-current")
        }
    }
    let waiting = false
    window.addEventListener(
        "scroll",
        () => {
            if (waiting) return
            waiting = true
            requestAnimationFrame(() => {
                waiting = false
                mark()
            })
        },
        { passive: true },
    )
    mark()
    outline.addEventListener("click", (event) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null
        if (!link || still()) return
        // Set for this one move, so arriving at a heading from another page never scrolls slowly into place
        root.style.scrollBehavior = "smooth"
        const settle = () => (root.style.scrollBehavior = "")
        window.addEventListener("scrollend", settle, { once: true })
        setTimeout(settle, 1500)
    })
}

/* ---------- search, within the version being read ---------- */
const dialog = $("search"),
    searchForm = $("search-form"),
    input = $("q"),
    hits = $("hits"),
    state = $("state"),
    version = document.body.dataset.version
let engine,
    activeHit = -1,
    lastPx = NaN,
    lastPy = NaN,
    keyboardNavUntil = 0
const hitLinks = () => [...hits.querySelectorAll("a")]
const setActiveHit = (index, scroll = true) => {
    const list = hitLinks()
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
    const list = hitLinks()
    if (list.length > 0 && activeHit < 0) setActiveHit(0, false)
    loadEngine().catch(() => (state.textContent = "Search could not load right now. Reload the page and try again"))
}
const findKey = $("find-key")
if (findKey && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
    findKey.textContent = "Cmd K"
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
    const list = hitLinks()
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
    const index = hitLinks().indexOf(link)
    if (index >= 0 && index !== activeHit) setActiveHit(index, false)
})
hits.addEventListener("pointermove", (event) => {
    const moved = event.clientX !== lastPx || event.clientY !== lastPy
    lastPx = event.clientX
    lastPy = event.clientY
    if (!moved || performance.now() < keyboardNavUntil) return
    const link = event.target instanceof Element ? event.target.closest("a") : null
    if (!link) return
    const index = hitLinks().indexOf(link)
    if (index >= 0 && index !== activeHit) setActiveHit(index, false)
})
let latest = 0
let renderedQuery = ""
let pendingEnter = false
const showResults = async (query) => {
    const turn = ++latest
    const trimmed = query.trim()
    if (!trimmed) {
        renderedQuery = ""
        pendingEnter = false
        hits.replaceChildren()
        state.textContent = ""
        setActiveHit(-1, false)
        return
    }
    const api = await loadEngine()
    const found = await api.debouncedSearch(trimmed, { filters: { version } }, 150)
    if (!found || turn !== latest) return
    const data = await Promise.all(found.results.slice(0, 8).map((result) => result.data()))
    if (turn !== latest) return
    renderedQuery = trimmed
    state.textContent = data.length ? "" : `Nothing found for "${trimmed}"`
    hits.replaceChildren(
        ...data.map((hit, index) => {
            const item = document.createElement("li")
            item.setAttribute("role", "presentation")
            const link = document.createElement("a")
            const title = document.createElement("strong")
            const excerpt = document.createElement("span")
            link.id = `hit-${index}`
            link.setAttribute("role", "option")
            link.href = hit.url
            title.textContent = hit.meta.title ?? hit.url
            // Pagefind escapes the page's text and marks the matching words itself
            excerpt.innerHTML = hit.excerpt
            link.append(title, excerpt)
            item.append(link)
            return item
        }),
    )
    setActiveHit(data.length > 0 ? 0 : -1, false)
    if (pendingEnter) {
        pendingEnter = false
        if (dialog.open && data.length > 0) hitLinks()[0]?.click()
    }
}
input.addEventListener("input", () => {
    pendingEnter = false
    showResults(input.value).catch(() => {
        pendingEnter = false
        state.textContent = "Search could not load right now. Reload the page and try again"
    })
})
