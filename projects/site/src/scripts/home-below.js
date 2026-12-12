// Lazy-loaded below-the-fold homepage sections: #wk, #try, #board, #more, #stp, #faq, #end
import {
    FE_META as FE,
    FEATURE_ART_SIZE,
    FEATURE_LIVE_ART,
    FEATURE_TINT as TINT,
    art,
    artSize,
    esc,
    featurePath,
    lv,
} from "./features-meta.js"

const $ = (i) => document.getElementById(i)
const byK = Object.fromEntries(FE.map((f) => [f.k, f]))

const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const SC = [
    [
        3.2,
        "auto",
        [
            ["bad", "xX_deals", "free nitro here spam.example"],
            ["bad", "xX_deals", "free nitro here spam.example"],
            ["bad", "xX_deals", "free nitro here spam.example"],
            ["r", "NeonFlux", "Removed them and logged it"],
        ],
    ],
    [
        18.67,
        "wel",
        [
            ["n", "", "Riley joined the server"],
            ["r", "NeonFlux", "Welcome Riley! Here's where to start"],
            ["c", "", ["Read the rules", "Pick your roles", "Say hello"]],
        ],
    ],
    [
        38.08,
        "ver",
        [
            ["n", "", "A new account arrives"],
            ["n", "", "Verification: Waiting for the check"],
            ["r", "NeonFlux", "Passed. They can talk now"],
        ],
    ],
    [
        45.5,
        "roles",
        [
            ["m", "Ana", "Can someone give me the artist role?"],
            ["m", "Mod", "You can pick it yourself on the website"],
            ["n", "", "Ana claimed Artist"],
        ],
    ],
    [
        59.25,
        "tic",
        [
            ["m", "Ben", "!ticket open"],
            ["r", "NeonFlux", "Ticket opened. Only you and staff can see this"],
            ["n", "", "Support replied two minutes later"],
        ],
    ],
    [
        71.83,
        "mod",
        [
            ["m", "Mod", "!mod warn @Sam don't post invite links"],
            [
                "r",
                "NeonFlux",
                "Case #41: Warning of @Sam succeeded. Member notified by DM. Warning limit reached, see case #42",
            ],
        ],
    ],
    [
        81,
        "msg",
        [
            ["n", "", "Written last Tuesday"],
            ["r", "NeonFlux", "Season 3 starts Saturday. Bring friends"],
            ["n", "", "Published at 09:00"],
        ],
    ],
    [
        91.33,
        "help",
        [
            ["m", "Lea", "How do I link my account?"],
            ["m", "Mod", "!answer link-account"],
            ["r", "NeonFlux", "Saved answer posted"],
            ["m", "Lea", "!solved"],
        ],
    ],
    [
        113.5,
        "eve",
        [
            ["n", "", "Game night: 14 going"],
            ["r", "NeonFlux", "Game night starts in 30 minutes"],
        ],
    ],
    [
        117.17,
        "voi",
        [
            ["n", "", "Sam joined Join to create"],
            ["r", "NeonFlux", "Moved Sam into Sam's room"],
        ],
    ],
    [135.5, "msg", [["r", "NeonFlux", "Neonsy is live on Twitch"]]],
    [156, "lev", [["r", "NeonFlux", "Ana reached level 20 and earned the Regular role"]]],
    [164.25, "pro", [["n", "", "Ben shared a new build on the showcase"]]],
]
const SAY = [
    "Someone floods a channel with links at 3 in the morning. Automod removes them before you wake up",
    "Someone new joins and gets a greeting and a short checklist",
    "A new account has to pass a check before it can talk",
    "Someone wants a role. They claim it on the website instead of asking a mod",
    "A member opens a ticket and talks to staff in private",
    "A member gets one warning too many and is timed out automatically",
    "Your announcement goes out when you scheduled it",
    "Staff post a saved answer with one command",
    "A reminder goes out before game night",
    "People join one voice channel and each gets a room of their own",
    "You go live on Twitch and the server gets an alert",
    "An active member levels up and earns a reward role automatically",
    "A member shares what they made on their own page",
]
const CHAN = [
    "automod-log",
    "welcome",
    "verify",
    "general",
    "ticket-ben",
    "mod-log",
    "announcements",
    "help-forum",
    "events",
    "voice-lobby",
    "live-alerts",
    "general",
    "showcase",
]

export function initBelowFold(ctx) {
    /* ---------- the week ---------- */
    const wk = $("wk"),
        rail = $("rail"),
        flEl = rail?.querySelector(".fl"),
        hdEl = rail?.querySelector(".hd"),
        feed = $("feed"),
        fea = $("fea"),
        cdayEl = $("cday"),
        ctimeEl = $("ctime"),
        sunEl = wk?.querySelector(":scope > .sun")
    let wVis0 = 0,
        wt = 0,
        wi = -1,
        wHold = 0,
        wPlay = true,
        wVis = false,
        sceneDone = true,
        lineT = [],
        lastDay = "",
        lastTimeStr = "",
        lastSteppedMin = -1,
        lastTimeAt = -Infinity,
        lastScaleStr = "",
        lastHdX = "",
        lastAriaNow = -1,
        lastSun = -1,
        lastRailW = 0

    const clearLineTimers = () => {
        if (!lineT.length) return
        for (let i = 0; i < lineT.length; i++) clearTimeout(lineT[i])
        lineT.length = 0
    }

    const syncRailHead = () => {
        if (!hdEl || lastRailW <= 0) return
        const ratio = Math.max(0, Math.min(1, wt / 168))
        const hdX = (ratio * lastRailW).toFixed(1)
        if (hdX !== lastHdX) {
            lastHdX = hdX
            hdEl.style.translate = `${hdX}px 0 0`
        }
    }

    const syncRailWidth = (w) => {
        if (w > 0 && w !== lastRailW) {
            lastRailW = w
            syncRailHead()
        }
    }

    const railFrag = document.createDocumentFragment()
    SC.forEach((s) => {
        const d = document.createElement("div")
        d.className = "dt"
        d.style.left = (s[0] / 168) * 100 + "%"
        railFrag.append(d)
        s.el = d
    })
    DAY.forEach((d, i) => {
        const e = document.createElement("div")
        e.className = "dy"
        e.style.left = (i / 7) * 100 + "%"
        e.textContent = d.slice(0, 3)
        railFrag.append(e)
    })
    rail.append(railFrag)

    new ResizeObserver((entries) => {
        const w = entries[entries.length - 1]?.contentRect.width ?? rail.clientWidth
        syncRailWidth(w)
    }).observe(rail)

    function wClock(force = false) {
        const h = wt % 24,
            d = Math.floor(wt / 24) % 7
        const day = DAY[d]
        if (day !== lastDay) {
            lastDay = day
            cdayEl.textContent = day
        }
        const now = performance.now()
        const steppedMin = Math.floor((h * 60) / 5) * 5
        if (force || (steppedMin !== lastSteppedMin && now - lastTimeAt >= 120)) {
            lastSteppedMin = steppedMin
            lastTimeAt = now
            const timeStr =
                String(Math.floor(steppedMin / 60)).padStart(2, "0") + ":" + String(steppedMin % 60).padStart(2, "0")
            if (timeStr !== lastTimeStr) {
                lastTimeStr = timeStr
                ctimeEl.textContent = timeStr
            }
        }
        const ratio = Math.max(0, Math.min(1, wt / 168))
        const scaleStr = ratio.toFixed(4)
        if (flEl && scaleStr !== lastScaleStr) {
            lastScaleStr = scaleStr
            flEl.style.transform = `scaleX(${scaleStr})`
        }
        syncRailHead()
        const ariaNow = Math.round(wt)
        if (ariaNow !== lastAriaNow) {
            lastAriaNow = ariaNow
            rail.setAttribute("aria-valuenow", String(ariaNow))
        }
        if (sunEl) {
            const sun = 0.18 + Math.max(0, Math.sin(((h - 6) / 12) * Math.PI)) * 0.36
            if (Math.abs(sun - lastSun) >= 0.01) {
                lastSun = sun
                sunEl.style.opacity = sun.toFixed(2)
            }
        }
    }

    function scene(i, box, instant) {
        clearLineTimers()
        const s = SC[i]
        box.innerHTML = `<div class="feed-head"><span class="feed-ch"><b>#</b>${CHAN[i] ?? "general"}</span><small>Example</small></div>`
        if (instant) {
            const frag = document.createDocumentFragment()
            s[2].forEach((l) => {
                const e = document.createElement("div")
                if (l[0] === "c") {
                    e.className = "ln r"
                    e.innerHTML = l[2].map((t) => `<span class="chk on"><i></i>${esc(t)}</span>`).join("")
                } else {
                    e.className = "ln " + (l[0] === "m" ? "" : l[0]) + (l[0] === "bad" ? " hit2" : "")
                    e.innerHTML = (l[1] ? `<b>${esc(l[1])}</b>` : "") + esc(l[2])
                }
                frag.append(e)
            })
            box.append(frag)
            sceneDone = true
            return
        }
        sceneDone = false
        let at = 120
        let lastDelay = 0
        s[2].forEach((l) => {
            const scheduledAt = at
            const add = () => {
                if (!wVis) return
                const e = document.createElement("div")
                if (l[0] === "c") {
                    e.className = "ln r"
                    e.innerHTML = l[2].map((t) => `<span class="chk"><i></i>${esc(t)}</span>`).join("")
                    box.append(e)
                    ;[...e.children].forEach((c, k) =>
                        lineT.push(setTimeout(() => wVis && c.classList.add("on"), 500 + k * 520)),
                    )
                    return
                }
                e.className = "ln " + (l[0] === "m" ? "" : l[0])
                e.innerHTML = (l[1] ? `<b>${esc(l[1])}</b>` : "") + esc(l[2])
                box.append(e)
                if (l[0] === "bad") {
                    lineT.push(setTimeout(() => wVis && e.classList.add("hit2"), 1250))
                    lineT.push(setTimeout(() => wVis && e.classList.add("gone"), 1850))
                }
            }
            lineT.push(setTimeout(add, scheduledAt))
            const endAt =
                l[0] === "c"
                    ? scheduledAt + 500 + Math.max(0, l[2].length - 1) * 520
                    : l[0] === "bad"
                      ? scheduledAt + 1850
                      : scheduledAt
            if (endAt > lastDelay) lastDelay = endAt
            at += l[0] === "bad" ? 230 : 640
        })
        lineT.push(
            setTimeout(() => {
                sceneDone = true
            }, lastDelay + 20),
        )
    }

    let feaImg = null,
        feaLink = null,
        feaDesc = null

    function wShow(i, instant) {
        wi = i
        const s = SC[i],
            f = byK[s[1]],
            [w, h] = FEATURE_ART_SIZE[f.k]
        SC.forEach((x, k) => {
            x.el.classList.toggle("done", x[0] <= s[0])
            x.el.classList.toggle("now", k === i)
        })
        if (!feaImg || !feaImg.isConnected) {
            feaImg = document.createElement("img")
            feaImg.alt = ""
            feaImg.decoding = "sync"
            const wrap = document.createElement("div")
            feaLink = document.createElement("a")
            feaDesc = document.createElement("p")
            wrap.append(feaLink, feaDesc)
            fea.replaceChildren(feaImg, wrap)
        }
        const nextSrc = art(f.k)
        if (feaImg.getAttribute("src") !== nextSrc) feaImg.src = nextSrc
        feaImg.width = w
        feaImg.height = h
        feaLink.href = featurePath(f)
        feaLink.textContent = s[1] === "msg" && i === 10 ? "Live alerts" : f.n
        feaDesc.textContent = SAY[i]
        scene(i, feed, instant || !ctx.getMotion())
    }

    function wStep(dt) {
        if (!wPlay || !wVis || !ctx.getMotion() || ctx.isScrolling?.()) return
        if (wHold > 0) {
            wHold -= dt
            return
        }
        const next = SC[(wi + 1) % SC.length]
        wt += 3.2 * dt
        if (wi === SC.length - 1 && wt >= 168) {
            wt = 0
            wi = -1
            SC.forEach((x) => x.el.classList.remove("done", "now"))
            wClock(true)
            return
        }
        let hitScene = false
        if (wi < SC.length - 1 && wt >= next[0]) {
            wt = next[0]
            wShow(wi + 1)
            wHold = Math.max(3.1, next[2].length * 0.95 + 0.8)
            hitScene = true
        }
        wClock(hitScene)
    }

    let railRect = null
    function wSeek(e, rect) {
        const r = rect ?? rail.getBoundingClientRect()
        syncRailWidth(r.width)
        const h = Math.max(0, Math.min(168, ((e.clientX - r.left) / r.width) * 168))
        let best = 0,
            bd = 1e9
        SC.forEach((s, i) => {
            const d = Math.abs(s[0] - h)
            if (d < bd) {
                bd = d
                best = i
            }
        })
        if (best === wi) return
        wt = SC[best][0]
        wShow(best)
        wHold = 3.4
        wClock(true)
    }

    let drag = false
    const endDrag = () => {
        drag = false
        railRect = null
    }
    rail.addEventListener("pointerdown", (e) => {
        drag = true
        railRect = rail.getBoundingClientRect()
        syncRailWidth(railRect.width)
        rail.setPointerCapture(e.pointerId)
        wSeek(e, railRect)
    })
    rail.addEventListener(
        "pointermove",
        (e) => {
            if (drag && railRect) {
                const h = ((e.clientX - railRect.left) / railRect.width) * 168
                const c = SC.findIndex((s) => Math.abs(s[0] - h) < 2.5)
                if (c >= 0 && c !== wi) wSeek(e, railRect)
            }
        },
        { passive: true },
    )
    rail.addEventListener("pointerup", endDrag)
    rail.addEventListener("pointercancel", endDrag)
    rail.addEventListener("lostpointercapture", endDrag)
    rail.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault()
            const n = (wi + (e.key === "ArrowRight" ? 1 : -1) + SC.length) % SC.length
            wt = SC[n][0]
            wShow(n)
            wHold = 3.4
            wClock(true)
        }
    })
    $("wkp").addEventListener("click", () => {
        wPlay = !wPlay
        const wkp = $("wkp")
        wkp.textContent = wPlay ? "Pause" : "Play"
        wkp.dataset.paused = String(!wPlay)
        if (wPlay) ctx.startFrame()
    })

    wt = SC[0][0]
    wShow(0, true)
    wClock(true)
    wi = 0
    wHold = 2

    new IntersectionObserver((es) => {
        wVis = es[es.length - 1].isIntersecting
        if (!wVis) {
            clearLineTimers()
            return
        }
        if (!wVis0 && ctx.getMotion()) {
            wVis0 = 1
            wHold = 3.6
        } else if (!sceneDone && wi >= 0) {
            scene(wi, feed, !wPlay || !ctx.getMotion())
        }
        ctx.startFrame()
    }).observe(wk)

    /* ---------- try it ---------- */
    let deckGen = 0
    let demoCleanup = null
    const cleanupDemo = () => {
        demoCleanup?.()
        demoCleanup = null
    }
    const rail2 = $("rail2")
    const initDeckK = ctx.getDeckK()
    rail2.innerHTML = [
        ["Safety", ["mod", "auto", "guard", "ver"]],
        ["Members", ["wel", "roles", "pro"]],
        ["Support", ["tic", "help"]],
        ["Activity", ["lev", "eve", "msg", "voi"]],
    ]
        .map(
            ([t, ks]) =>
                `<div class="dg" style="--n:${ks.length}"><small>${String(t)}</small><div>${ks
                    .map(
                        (k) =>
                            `<button data-k="${k}" aria-pressed="${String(k === initDeckK)}"><img src="${art(k)}" alt="" ${artSize(k)} loading="lazy" decoding="async"><span>${byK[k].n}</span></button>`,
                    )
                    .join("")}</div></div>`,
        )
        .join("")

    function deckShow(k, initial = false) {
        if (!initial && k === ctx.getDeckK() && $("stage")?.firstChild) return Promise.resolve()
        ctx.setDeckK(k)
        const gen = ++deckGen
        const pick = rail2.querySelector(`button[data-k="${k}"]`)
        if (pick && (!initial || k !== "mod")) {
            const targetScroll = pick.offsetLeft - (rail2.clientWidth - pick.offsetWidth) / 2
            rail2.scrollLeft = targetScroll
        }
        rail2.querySelectorAll("button").forEach((b) => {
            const next = String(b.dataset.k === k)
            if (b.getAttribute("aria-pressed") !== next) b.setAttribute("aria-pressed", next)
        })
        const f = byK[k],
            st = $("stage"),
            mv = FEATURE_LIVE_ART[k]
        return ctx.loadDemos().then((demos) => {
            if (gen !== deckGen || !ctx.homeOn()) return
            cleanupDemo()
            ctx.unbindPills(st)
            st.innerHTML = `<div class="scn" style="--tc:${TINT[k]}"><div class="scnd"><div class="scna">${mv ? lv(mv, "ic", true) : `<img src="${art(k)}" alt="" ${artSize(k)} decoding="sync">`}</div><div class="scnh"><div><h3>${f.n}</h3><p>${f.l}</p></div><a class="more" href="${featurePath(f)}">More about ${f.n}<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a></div>${demos.demoMarkup(k)}</div></div>`
            demoCleanup = demos.initDemo(k, ctx) ?? null
            ctx.watch(st)
            ctx.enhance(st)
        })
    }

    rail2.addEventListener("click", (e) => {
        const b = e.target.closest("button")
        if (b) deckShow(b.dataset.k)
    })
    ctx.enhance($("try"))
    const demoObserver = new IntersectionObserver(
        (entries, observer) => {
            if (!entries.some((entry) => entry.isIntersecting) || !ctx.homeOn()) return
            observer.disconnect()
            if (!deckGen)
                void deckShow(initDeckK, true).catch(() => {
                    if (deckGen === 1) $("stage").textContent = "The example could not load. Select a tool to try again"
                })
        },
        { rootMargin: "240px 0px" },
    )
    demoObserver.observe($("try"))

    /* ---------- the dashboard, as an example ---------- */
    const BW = [
        ["Tickets", true],
        ["Levels", false],
        ["Welcome messages", true],
        ["Automod", true],
    ]
    let bwSaved = BW.map((r) => r[1]),
        bwNow = bwSaved.slice()
    function bwDraw() {
        const dirty2 = bwNow.some((v, i) => v !== bwSaved[i])
        const bwl = $("bwl")
        if (!bwl.firstElementChild) {
            bwl.innerHTML =
                BW.map(
                    (r, i) =>
                        `<div class="bwrow"><span>${r[0]}</span><button class="tog" type="button" role="switch" aria-label="${r[0]}" aria-checked="${bwNow[i]}" data-i="${i}"><i></i></button></div>`,
                ).join("") + `<button class="main" id="bws" type="button" aria-disabled="${!dirty2}">Save</button>`
        }
        const rows = bwl.querySelectorAll(".bwrow")
        BW.forEach((_, i) => {
            const row = rows[i]
            if (!row) return
            const dirtyRow = bwNow[i] !== bwSaved[i]
            const label = row.querySelector("span")
            if (label) {
                let note = label.querySelector("em")
                if (dirtyRow && !note) {
                    note = document.createElement("em")
                    note.textContent = "Not saved yet"
                    label.append(note)
                } else if (!dirtyRow && note) {
                    note.remove()
                }
            }
            row.querySelector(".tog")?.setAttribute("aria-checked", String(bwNow[i]))
        })
        $("bws")?.setAttribute("aria-disabled", String(!dirty2))
    }
    const diffArrow = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`
    $("bwl").addEventListener("click", (e) => {
        const t = e.target.closest(".tog")
        if (t) {
            bwNow[+t.dataset.i] = !bwNow[+t.dataset.i]
            bwDraw()
        } else if (e.target.closest("#bws")) {
            if (!bwNow.some((v, i) => v !== bwSaved[i])) return
            bwNow.forEach((v, i) => {
                if (v !== bwSaved[i]) {
                    const a = document.createElement("div")
                    a.className = "bwe"
                    a.innerHTML = `<span class="bwe-msg"><b>You</b> changed ${BW[i][0]}</span><span class="bw-diff ${v ? "on" : "off"}">${bwSaved[i] ? "On" : "Off"}${diffArrow}${v ? "On" : "Off"}</span>`
                    $("bwa").prepend(a)
                    while ($("bwa").children.length > 4) $("bwa").lastChild.remove()
                }
            })
            bwSaved = bwNow.slice()
            bwDraw()
        }
    })
    $("bwa").innerHTML =
        `<div class="bwe"><span class="bwe-msg"><b>Alex</b> changed Warning limit</span><span class="bw-diff on">5${diffArrow}3</span></div><div class="bwe"><span class="bwe-msg"><b>Mia</b> changed Welcome messages</span><span class="bw-diff on">Off${diffArrow}On</span></div><div class="bwe"><span class="bwe-msg"><b>Alex</b> changed Tickets</span><span class="bw-diff on">Off${diffArrow}On</span></div><div class="bwe"><span class="bwe-msg"><b>Sam</b> changed Automod</span><span class="bw-diff on">Off${diffArrow}On</span></div>`
    bwDraw()
    $("bwr").innerHTML = ["Europe", "Game nights", "Announcements"]
        .map((r) => `<button class="alt" aria-pressed="false">${r}</button>`)
        .join("")
    $("bwr").addEventListener("click", (e) => {
        const b = e.target.closest("button")
        if (b) b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))
    })
    document.querySelector(".bwt").addEventListener("click", (e) => {
        const b = e.target.closest("button")
        if (!b) return
        document.querySelectorAll(".bwt button").forEach((x) => {
            const next = String(x === b)
            if (x.getAttribute("aria-pressed") !== next) x.setAttribute("aria-pressed", next)
        })
        document.querySelectorAll(".bwv").forEach((v) => {
            const inactive = v.dataset.v !== b.dataset.v
            v.inert = inactive
            v.setAttribute("aria-hidden", String(inactive))
        })
    })
    ctx.enhance($("board"))

    /* ---------- smaller features, setup, faq, end ---------- */
    $("vote").addEventListener("click", (e) => {
        const btn = e.currentTarget
        const on = btn.getAttribute("aria-pressed") !== "true"
        btn.setAttribute("aria-pressed", String(on))
        btn.querySelector("b").textContent = on ? "15" : "14"
    })
    if ($("tbk")) $("tbk").innerHTML = lv("12-data-database")

    document.querySelectorAll("#stp pre").forEach((pre) => {
        const codeEl = pre.querySelector("code")
        const rawCode = codeEl.textContent ?? ""
        codeEl.innerHTML = rawCode
            .split("\n")
            .map((line) =>
                line
                    .split(" ")
                    .map((w, i) =>
                        i === 0
                            ? `<span class="hc">${w}</span>`
                            : w.startsWith("--")
                              ? `<span class="hf">${w}</span>`
                              : /^https?:|\//.test(w)
                                ? `<span class="hu">${w}</span>`
                                : `<span class="hs">${w}</span>`,
                    )
                    .join(" "),
            )
            .join("\n")
        const b = document.createElement("button")
        b.type = "button"
        b.className = "cpy"
        b.textContent = "Copy"
        let copyTimer = 0
        let copyGen = 0
        b.addEventListener("click", () => {
            const turn = ++copyGen
            clearTimeout(copyTimer)
            navigator.clipboard
                .writeText(rawCode)
                .then(() => {
                    if (turn !== copyGen) return
                    b.textContent = "Copied"
                    b.dataset.copied = "true"
                    delete b.dataset.error
                })
                .catch(() => {
                    if (turn !== copyGen) return
                    b.textContent = "Select it"
                    b.dataset.error = "true"
                    delete b.dataset.copied
                })
                .finally(() => {
                    if (turn !== copyGen) return
                    clearTimeout(copyTimer)
                    copyTimer = setTimeout(() => {
                        if (turn !== copyGen) return
                        b.textContent = "Copy"
                        delete b.dataset.copied
                        delete b.dataset.error
                    }, 1500)
                })
        })
        pre.append(b)
    })

    const faqSec = $("faq")
    const faqQs = faqSec?.querySelector(".qs")
    const faqItems = [...document.querySelectorAll("#faq details")]
    const faqAnims = new WeakMap()
    let lastFaqWidth = 0
    let pendingFaqMeasure = false
    let faqSeen = false
    const measureFaq = (force = false) => {
        if (!faqQs || !faqItems.length) return
        const width = faqQs.getBoundingClientRect().width
        if (!width) return
        if (!force && Math.abs(width - lastFaqWidth) < 0.5) return
        if (faqItems.some((d) => faqAnims.has(d))) {
            pendingFaqMeasure = true
            return
        }
        pendingFaqMeasure = false
        let closedHeight = 0
        let maxAnswer = 0
        const closed = []
        for (const d of faqItems) {
            const summary = d.querySelector("summary")
            if (summary) {
                closedHeight +=
                    summary.getBoundingClientRect().height + (parseFloat(getComputedStyle(d).borderTopWidth) || 0)
            }
            if (d.open) {
                const p = d.querySelector(".qa > p")
                if (p) maxAnswer = Math.max(maxAnswer, p.getBoundingClientRect().height)
            } else {
                closed.push(d)
            }
        }
        if (closed.length) {
            for (const d of closed) {
                d.classList.add("measuring")
                d.open = true
            }
            for (const d of closed) {
                const p = d.querySelector(".qa > p")
                if (p) maxAnswer = Math.max(maxAnswer, p.getBoundingClientRect().height)
            }
            for (const d of closed) {
                d.open = false
                d.classList.remove("measuring")
            }
        }
        if (closedHeight > 0) {
            lastFaqWidth = width
            faqQs.style.setProperty("--faq-min-h", `${Math.ceil(closedHeight + maxAnswer)}px`)
        }
    }
    const activateFaqMeasure = () => {
        if (faqSeen) return
        faqSeen = true
        measureFaq(true)
        const restCss = $("rest-css")
        if (restCss && restCss.media !== "all") {
            restCss.addEventListener(
                "load",
                () => {
                    if (faqSeen) measureFaq(true)
                },
                { once: true },
            )
        }
        if (faqQs && "ResizeObserver" in window) {
            new ResizeObserver(() => {
                if (faqSeen) measureFaq(false)
            }).observe(faqQs)
        }
        if (document.fonts && document.fonts.status !== "loaded") {
            void document.fonts.ready.then(
                () => {
                    if (faqSeen) measureFaq(true)
                },
                () => {},
            )
        }
    }
    if (faqSec && "IntersectionObserver" in window) {
        const faqIo = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return
                faqIo.disconnect()
                activateFaqMeasure()
            },
            { rootMargin: "400px 0px" },
        )
        faqIo.observe(faqSec)
    } else if (faqSec) {
        activateFaqMeasure()
    }
    faqSec?.addEventListener("contentvisibilityautostatechange", (e) => {
        if (e.skipped) return
        if (!faqSeen) activateFaqMeasure()
        else measureFaq(false)
    })

    const FAQ_DURATION = 240
    const FAQ_OPEN_EASE = "cubic-bezier(0.16, 1, 0.3, 1)"
    const FAQ_CLOSE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)"
    const shutFaq = (d, instant = false, easing = FAQ_CLOSE_EASE) => {
        if (!d.open) return null
        const qa = d.querySelector(".qa")
        const prev = faqAnims.get(d)
        const from = qa ? qa.getBoundingClientRect().height : 0
        const rawOpacity = qa ? parseFloat(getComputedStyle(qa).opacity) : 1
        const fromOpacity = Number.isFinite(rawOpacity) ? rawOpacity : 1
        if (prev) {
            prev.cancel()
            faqAnims.delete(d)
        }
        d.classList.remove("on")
        if (instant || !ctx.getMotion() || !qa || from <= 0) {
            d.classList.remove("closing")
            d.open = false
            return null
        }
        d.classList.add("closing")
        const a = qa.animate(
            [
                { height: `${from}px`, opacity: fromOpacity },
                { height: "0px", opacity: 0 },
            ],
            { duration: FAQ_DURATION, easing, fill: "both" },
        )
        faqAnims.set(d, a)
        a.finished.then(
            () => {
                if (faqAnims.get(d) !== a) return
                faqAnims.delete(d)
                d.open = false
                d.classList.remove("closing")
                a.cancel()
                if (pendingFaqMeasure) measureFaq(true)
            },
            () => {},
        )
        return a
    }
    faqItems.forEach((d) =>
        d.querySelector("summary").addEventListener("click", (e) => {
            e.preventDefault()
            if (!faqSeen) activateFaqMeasure()
            if (d.classList.contains("on")) return void shutFaq(d)
            for (const o of faqItems) {
                if (o === d || !o.open) continue
                if (o.classList.contains("closing") && faqAnims.has(o)) continue
                shutFaq(o, false, FAQ_OPEN_EASE)
            }
            const qa = d.querySelector(".qa")
            const prev = faqAnims.get(d)
            const wasClosing = d.open && d.classList.contains("closing")
            const from = wasClosing && qa ? qa.getBoundingClientRect().height : 0
            const rawOpacity = wasClosing && qa ? parseFloat(getComputedStyle(qa).opacity) : 0
            const fromOpacity = Number.isFinite(rawOpacity) ? rawOpacity : 0
            if (prev) {
                prev.cancel()
                faqAnims.delete(d)
            }
            d.classList.remove("closing")
            d.open = true
            d.classList.add("on")
            if (!ctx.getMotion() || !qa) return
            const to = qa.getBoundingClientRect().height
            const a = qa.animate(
                [
                    { height: `${from}px`, opacity: fromOpacity },
                    { height: `${to}px`, opacity: 1 },
                ],
                { duration: FAQ_DURATION, easing: FAQ_OPEN_EASE, fill: "backwards" },
            )
            faqAnims.set(d, a)
            a.finished.then(
                () => {
                    if (faqAnims.get(d) === a) {
                        faqAnims.delete(d)
                        if (pendingFaqMeasure) measureFaq(true)
                    }
                },
                () => {},
            )
        }),
    )

    const orb = $("orb"),
        endEl = $("end")
    orb.innerHTML = FE.map((f, i) => {
        const t = (i / FE.length) * Math.PI * 2 + 0.26
        return `<a href="${featurePath(f)}" aria-label="${f.n}" title="${f.n}" style="left:${(50 + 45 * Math.cos(t)).toFixed(1)}%;top:${(50 + 41 * Math.sin(t)).toFixed(1)}%;--d:${(0.5 + (i % 3) * 0.5).toFixed(1)};--o:${i}"><img src="${art(f.k)}" alt="" ${artSize(f.k)} loading="lazy" decoding="async"></a>`
    }).join("")
    let endMoveRaf = 0,
        endX = 0,
        endY = 0,
        endRect = null
    const invalidateEndRect = () => {
        endRect = null
    }
    addEventListener("scroll", invalidateEndRect, { passive: true })
    addEventListener("resize", invalidateEndRect, { passive: true })
    endEl.addEventListener("pointerenter", invalidateEndRect, { passive: true })
    endEl.addEventListener(
        "pointermove",
        (e) => {
            if (!ctx.getMotion() || e.pointerType === "touch") return
            endX = e.clientX
            endY = e.clientY
            if (endMoveRaf) return
            endMoveRaf = requestAnimationFrame(() => {
                endMoveRaf = 0
                if (!endRect) endRect = endEl.getBoundingClientRect()
                if (!endRect.width || !endRect.height) return
                orb.style.setProperty("--px", ((endX - endRect.left) / endRect.width - 0.5).toFixed(3))
                orb.style.setProperty("--py", ((endY - endRect.top) / endRect.height - 0.5).toFixed(3))
            })
        },
        { passive: true },
    )

    return {
        step: wStep,
        isActive: () => ctx.getMotion() && wPlay && wVis && !ctx.isScrolling?.(),
        syncMotion() {
            if (!ctx.getMotion()) {
                clearLineTimers()
                if (wi >= 0 && !sceneDone) scene(wi, feed, true)
            } else if (wVis) {
                ctx.startFrame()
            }
        },
        deckShow,
        cleanupDemo,
    }
}
