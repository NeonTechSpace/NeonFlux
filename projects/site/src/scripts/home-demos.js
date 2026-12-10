// Lazy-loaded interactive feature demos shared by the homepage #try deck and /features/* pages
import { esc } from "./features-meta.js"

const $ = (i) => document.getElementById(i)

const HUES = {
    You: 250,
    Riley: 200,
    Mia: 280,
    Ben: 220,
    Lea: 300,
    Mod: 265,
    Support: 265,
    Sam: 230,
    xX_deals: 340,
    Alex: 190,
}

function makeMsg(who, t, c) {
    const e = document.createElement("div"),
        bot = who === "NeonFlux"
    e.className = "m " + (c || "")
    e.innerHTML =
        (who
            ? `<i class="av${bot ? " bot" : ""}" style="--h:${HUES[who] ?? 240}">${bot ? '<img src="/art/neonflux-bot.webp" alt="" width="80" height="88" decoding="sync">' : esc(who[0])}</i>`
            : "") + `<div>${who ? `<b>${esc(who)}${bot ? "<em>Bot</em>" : ""}</b>` : ""}<span>${t}</span></div>`
    return e
}

function M(b, who, t, c) {
    const e = makeMsg(who, t, c)
    b.append(e)
    b.scrollTop = b.scrollHeight
    return e
}

function seedMsgs(b, list) {
    if (!list.length) return
    const frag = document.createDocumentFragment()
    for (let i = 0; i < list.length; i++) {
        const x = list[i]
        frag.append(makeMsg(x[0], x[1], x[2]))
    }
    b.append(frag)
    b.scrollTop = b.scrollHeight
}

function createScope() {
    const timers = new Set()
    let gen = 0
    return {
        get gen() {
            return gen
        },
        after(fn, ms) {
            const turn = gen
            const id = setTimeout(() => {
                timers.delete(id)
                if (turn === gen) fn()
            }, ms)
            timers.add(id)
            return id
        },
        later(fn, ms, getMotion) {
            if (!getMotion()) {
                fn()
                return 0
            }
            return this.after(fn, ms)
        },
        cancel(id) {
            if (!id) return
            clearTimeout(id)
            timers.delete(id)
        },
        clear() {
            gen++
            for (const id of timers) clearTimeout(id)
            timers.clear()
        },
    }
}

function demoBlock() {
    return `<section class="sec"><p class="exm">Example</p><div class="dm" id="dm"></div></section>`
}

function room(d, k, task, ctrl, head, body, ctx, scope) {
    ctx.unbindPills(d)
    d.className = "dm dm2"
    d.innerHTML = `<div class="dc"><p class="dtask">${task}</p>${ctrl}<button class="again" id="dag">Start again</button></div><div class="cw"><div class="cwh">${head}</div><div class="cwb" id="dlg">${body || ""}</div></div>`
    ctx.enhance(d)
    $("dag").onclick = () => {
        scope.clear()
        DEMO[k](d, ctx, scope)
    }
    return $("dlg")
}

function steps(d, k, task, head, seed, list, ctx, scope) {
    const lg = room(
        d,
        k,
        task,
        `<ol class="dsteps">${list.map((x) => `<li data-n="${list.indexOf(x) + 1}">${x[0]}</li>`).join("")}</ol><button class="main" id="dgo"></button>`,
        head,
        "",
        ctx,
        scope,
    )
    seedMsgs(lg, seed)
    let i = 0
    const pending = []
    const clearPending = (flush) => {
        while (pending.length) {
            const item = pending.shift()
            scope.cancel(item.id)
            if (flush && lg.isConnected && $("dlg") === lg) M(lg, item.msg[0], item.msg[1], item.msg[2])
        }
    }
    const go = $("dgo"),
        items = [...d.querySelectorAll(".dsteps li")],
        paint = () => {
            items.forEach((el, n) => {
                el.classList.toggle("done", n < i)
                el.classList.toggle("now", n === i)
            })
            go.textContent = i < list.length ? list[i][1] : "Done"
            go.disabled = i >= list.length
        }
    paint()
    go.onclick = () => {
        if (i >= list.length) return
        const cur = list[i]
        clearPending(!cur[3])
        i++
        paint()
        if (cur[3]) {
            d.querySelector(".cwh").innerHTML = cur[3]
            lg.innerHTML = ""
        }
        cur[2].forEach((x, n) => {
            if (n === 0 || !ctx.getMotion()) {
                if (lg.isConnected && $("dlg") === lg) M(lg, x[0], x[1], x[2])
                return
            }
            const item = { id: 0, msg: x }
            pending.push(item)
            item.id = scope.after(() => {
                const at = pending.indexOf(item)
                if (at >= 0) pending.splice(at, 1)
                if (lg.isConnected && $("dlg") === lg) M(lg, x[0], x[1], x[2])
            }, n * 420)
        })
    }
}

const DEMO = {
    auto(d, ctx, scope) {
        const lg = room(
            d,
            "auto",
            "Someone posts a blocked link. Choose what Automod does, then post it",
            '<p class="drule">Rule: Block links to <code>spam.example</code></p><div class="row seg" role="group" aria-label="Automod mode"><button id="mE" aria-pressed="true">Enforce</button><button id="mD" aria-pressed="false">Dry run</button></div><button class="main" id="dgo">Post the link</button>',
            "<span>#</span> general",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            ["Mia", "Anyone up for a match tonight?"],
            ["Ben", "I'm in after dinner"],
            ["Lea", "Same here, save me a spot"],
        ])
        let dry = false
        const go = $("dgo")
        const set = (v) => {
            dry = v
            $("mE").setAttribute("aria-pressed", String(!v))
            $("mD").setAttribute("aria-pressed", String(v))
        }
        $("mE").onclick = () => set(false)
        $("mD").onclick = () => set(true)
        go.onclick = () => {
            if (go.disabled) return
            const isDry = dry
            go.disabled = true
            const e = M(lg, "xX_deals", "free nitro here spam.example")
            scope.later(
                () => {
                    if (!lg.isConnected || $("dlg") !== lg) return
                    go.disabled = false
                    if (isDry)
                        M(lg, "NeonFlux", "Dry run: This would be removed. Nothing was touched, and it's in the log")
                    else {
                        e.classList.add("struck")
                        M(lg, "NeonFlux", "Removed the message from xX_deals and logged it")
                    }
                },
                500,
                ctx.getMotion,
            )
        }
    },
    guard(d, ctx, scope) {
        const lg = room(
            d,
            "guard",
            "An account starts deleting channels. Choose how anti-nuke is set and whose account it is, then run it",
            '<div class="row seg" role="group" aria-label="Anti-nuke mode"><button id="mD" aria-pressed="true">Dry run</button><button id="mE" aria-pressed="false">Enforce</button></div><div class="row seg" role="group" aria-label="Whose account"><button id="wS" aria-pressed="true">A moderator</button><button id="wO" aria-pressed="false">The owner</button></div><button class="main" id="dgo">Run it</button>',
            "<span>#</span> staff-log",
            "",
            ctx,
            scope,
        )
        let enforce = false,
            owner = false,
            running = false
        const mD = $("mD"),
            mE = $("mE"),
            wS = $("wS"),
            wO = $("wO"),
            go = $("dgo"),
            toggles = [mD, mE, wS, wO]
        const pick = (on, off, value) => {
            on.setAttribute("aria-pressed", "true")
            off.setAttribute("aria-pressed", "false")
            return value
        }
        mD.onclick = () => {
            if (!running) enforce = pick(mD, mE, false)
        }
        mE.onclick = () => {
            if (!running) enforce = pick(mE, mD, true)
        }
        wS.onclick = () => {
            if (!running) owner = pick(wS, wO, false)
        }
        wO.onclick = () => {
            if (!running) owner = pick(wO, wS, true)
        }
        go.onclick = () => {
            if (running) return
            running = true
            go.dataset.busy = "true"
            toggles.forEach((b) => (b.disabled = true))
            const isOwner = owner,
                isEnforce = enforce,
                who = isOwner ? "Riley, the owner," : "Sam"
            M(lg, "", `${who} deleted #general`, "sys")
            scope.later(
                () => lg.isConnected && $("dlg") === lg && M(lg, "", `${who} deleted #help`, "sys"),
                350,
                ctx.getMotion,
            )
            scope.later(
                () => lg.isConnected && $("dlg") === lg && M(lg, "", `${who} deleted #memes`, "sys"),
                700,
                ctx.getMotion,
            )
            scope.later(
                () => {
                    running = false
                    delete go.dataset.busy
                    toggles.forEach((b) => (b.disabled = false))
                    if (!lg.isConnected || $("dlg") !== lg) return
                    if (isOwner)
                        M(lg, "NeonFlux", "Alert only: I can't act on the server owner, so staff need to step in")
                    else if (isEnforce)
                        M(
                            lg,
                            "NeonFlux",
                            "Took Sam's roles with dangerous permissions. !antinuke restore gives those back",
                        )
                    else M(lg, "NeonFlux", "Dry run: Recorded and staff told. Nothing was touched")
                },
                1100,
                ctx.getMotion,
            )
        }
    },
    ver(d, ctx, scope) {
        const lg = room(
            d,
            "ver",
            "Drag the spark into the ring. The real check is harder and moves",
            '<div class="spk" id="spk"><b style="left:82%;top:50%"></b><i id="spark" tabindex="0" role="application" aria-label="Spark. Drag it, or use the arrow keys, to reach the ring" style="left:12%;top:50%"></i></div><button class="alt" id="dhelp">I can\'t use motion</button>',
            "<span>#</span> verify",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            ["", "Riley joined the server", "sys"],
            ["NeonFlux", "Welcome, Riley. Pass the check to see the rest of the server"],
            ["", "Riley can only see this channel for now", "sys"],
        ])
        const a = $("spk"),
            s = $("spark")
        let x = 0.12,
            y = 0.5,
            done = false,
            dr = false,
            spkRect = null
        const put = (rect) => {
            s.style.left = x * 100 + "%"
            s.style.top = y * 100 + "%"
            const r = rect ?? a.getBoundingClientRect()
            if (!done && Math.hypot((x - 0.82) * r.width, (y - 0.5) * r.height) < 26) {
                done = true
                a.classList.add("done")
                M(lg, "NeonFlux", "Verified, Riley. You now have the Member role")
            }
        }
        const endDrag = () => {
            dr = false
            spkRect = null
        }
        s.addEventListener("pointerdown", (e) => {
            dr = true
            spkRect = a.getBoundingClientRect()
            s.setPointerCapture(e.pointerId)
        })
        s.addEventListener(
            "pointermove",
            (e) => {
                if (!dr || !spkRect) return
                x = Math.max(0.03, Math.min(0.97, (e.clientX - spkRect.left) / spkRect.width))
                y = Math.max(0.1, Math.min(0.9, (e.clientY - spkRect.top) / spkRect.height))
                put(spkRect)
            },
            { passive: true },
        )
        s.addEventListener("pointerup", endDrag)
        s.addEventListener("pointercancel", endDrag)
        s.addEventListener("lostpointercapture", endDrag)
        s.addEventListener("keydown", (e) => {
            const k = {
                ArrowLeft: [-0.03, 0],
                ArrowRight: [0.03, 0],
                ArrowUp: [0, -0.06],
                ArrowDown: [0, 0.06],
            }[e.key]
            if (k) {
                e.preventDefault()
                x = Math.max(0.03, Math.min(0.97, x + k[0]))
                y = Math.max(0.1, Math.min(0.9, y + k[1]))
                put()
            }
        })
        const helpBtn = $("dhelp")
        helpBtn.onclick = () => {
            if (helpBtn.disabled) return
            helpBtn.disabled = true
            M(lg, "NeonFlux", "No problem. Ask staff here and they can let you in")
        }
    },
    wel(d, ctx, scope) {
        const it = [
            ["Read the rules", ["", "Riley read the rules", "sys"]],
            ["Pick your roles", ["", "Riley picked Game nights", "sys"]],
            ["Say hello", ["Riley", "Hello everyone!"]],
        ]
        const lg = room(
            d,
            "wel",
            "You're Riley, and you just joined. Tick off the list",
            `<div class="chk2">${it.map((t) => `<button aria-pressed="false"><i></i>${String(t[0])}</button>`).join("")}</div><div class="bar2"><i id="wb"></i></div>`,
            "<span>#</span> welcome",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            ["", "Riley joined the server", "sys"],
            ["Mia", "Hi Riley, good to have you"],
            ["NeonFlux", "Welcome, Riley! Here's where to start: Read the rules, pick your roles and say hello"],
        ])
        const bs = [...d.querySelectorAll(".chk2 button")]
        let said = false
        bs.forEach((b, i) => {
            b.onclick = () => {
                if (b.getAttribute("aria-pressed") === "true") return
                b.setAttribute("aria-pressed", "true")
                M(lg, it[i][1][0], it[i][1][1], it[i][1][2])
                const n = bs.filter((x) => x.getAttribute("aria-pressed") === "true").length
                $("wb").style.setProperty("--v", (n / 3) * 100 + "%")
                if (n === 3 && !said) {
                    said = true
                    scope.later(
                        () =>
                            lg.isConnected &&
                            $("dlg") === lg &&
                            M(lg, "NeonFlux", "That's everything, Riley. You're all set"),
                        400,
                        ctx.getMotion,
                    )
                }
            }
        })
    },
    tic(d, ctx, scope) {
        steps(
            d,
            "tic",
            "Riley needs help from staff",
            "<span>#</span> general",
            [
                ["Mia", "Anyone seen the new event?"],
                ["Riley", "My role disappeared, who can help?"],
                ["Mod", "Open a ticket so we can look at it privately"],
            ],
            [
                [
                    "Ask for a ticket",
                    "Send !ticket open",
                    [
                        ["Riley", "<code>!ticket open</code>"],
                        ["NeonFlux", "The questions are in your DMs, Riley"],
                    ],
                ],
                [
                    "Answer in your DMs",
                    "Answer the question",
                    [
                        ["NeonFlux", "What do you need help with?"],
                        ["Riley", "My Member role is gone"],
                        ["NeonFlux", "That's every question. Send <code>!ticket submit 1 private</code> to open it"],
                    ],
                    "Direct message with NeonFlux",
                ],
                [
                    "Open it privately",
                    "Send it to staff",
                    [
                        ["Riley", "<code>!ticket submit 1 private</code>"],
                        ["NeonFlux", "Ticket opened. Only you and support can see it"],
                    ],
                ],
                [
                    "Staff reply",
                    "Let staff reply",
                    [
                        ["Support", "Fixed it. Can you check?"],
                        ["Riley", "It's back, thanks!"],
                    ],
                    "<span>#</span> ticket-riley",
                ],
                [
                    "Close it",
                    "Send !ticket close",
                    [
                        ["Riley", "<code>!ticket close</code>"],
                        ["NeonFlux", "Ticket closed, and the transcript is saved"],
                    ],
                ],
            ],
            ctx,
            scope,
        )
    },
    help(d, ctx, scope) {
        steps(
            d,
            "help",
            "Lea asks something staff have answered before. Post the saved answer",
            "<span>#</span> help-forum",
            [
                ["Lea", "How do I link my account?"],
                ["NeonFlux", "Thanks for posting, Lea. Someone will be with you soon"],
                ["Ben", "I was going to ask the same thing"],
            ],
            [
                [
                    "Staff post a saved answer",
                    "Send !answer link-account",
                    [
                        ["Mod", "<code>!answer link-account</code>"],
                        ["NeonFlux", "Open Settings, then Accounts, then press Link"],
                    ],
                ],
                [
                    "Lea closes the post",
                    "Send !solved",
                    [
                        ["Lea", "<code>!solved</code>"],
                        ["NeonFlux", "Marked as solved and closed"],
                    ],
                ],
            ],
            ctx,
            scope,
        )
    },
    lev(d, ctx, scope) {
        let xp = 1570
        const lg = room(
            d,
            "lev",
            "You're nearly at level 4, which earns a role. Send a message",
            '<div class="rank"><b id="lv">Level 3</b><span id="lx"></span><div class="bar2"><i id="lb"></i></div></div><button class="main" id="dgo">Send a message</button>',
            "<span>#</span> general",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            ["Mia", "Good game last night"],
            ["Ben", "That last round was close"],
            ["You", "Same time this week?"],
        ])
        const say = ["I'll bring the snacks", "Who's hosting?", "See you all then", "Count me in"]
        let n = 0,
            pendingLevel = null
        const levelText = (l) =>
            l === 4 ? "You reached level 4 and earned the Regular role" : `You reached level ${l}`
        const flushLevel = () => {
            if (!pendingLevel) return
            const cur = pendingLevel
            pendingLevel = null
            scope.cancel(cur.id)
            if (lg.isConnected && $("dlg") === lg) M(lg, "NeonFlux", levelText(cur.level))
        }
        const up = () => {
            const l = Math.floor(Math.sqrt(xp / 100)),
                a = 100 * l * l,
                b = 100 * (l + 1) * (l + 1)
            $("lv").textContent = "Level " + l
            $("lx").textContent = `${xp - a} of ${b - a} XP to level ${l + 1}`
            $("lb").style.setProperty("--v", ((xp - a) / (b - a)) * 100 + "%")
        }
        up()
        $("dgo").onclick = () => {
            flushLevel()
            const was = Math.floor(Math.sqrt(xp / 100))
            xp += 15
            M(lg, "You", say[n++ % say.length])
            up()
            const l = Math.floor(Math.sqrt(xp / 100))
            if (l > was) {
                if (!ctx.getMotion()) {
                    M(lg, "NeonFlux", levelText(l))
                } else {
                    const entry = { level: l, id: 0 }
                    pendingLevel = entry
                    entry.id = scope.after(() => {
                        if (pendingLevel === entry) pendingLevel = null
                        if (lg.isConnected && $("dlg") === lg) M(lg, "NeonFlux", levelText(l))
                    }, 300)
                }
            }
        }
    },
    eve(d, ctx, scope) {
        const lg = room(
            d,
            "eve",
            "Say whether you're coming, then jump ahead to the reminder",
            '<div class="evc"><b>Game night</b><span>Saturday, 20:00 Berlin time</span><span>Bring your own snacks</span></div><div class="row seg" role="group" aria-label="Your answer"><button data-v="going" aria-pressed="false">Going</button><button data-v="maybe" aria-pressed="false">Maybe</button><button data-v="not-going" aria-pressed="false">Not going</button></div><div class="who" id="who"></div><button class="alt" id="dgo">Jump to the reminder</button>',
            "<span>#</span> events",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            [
                "NeonFlux",
                "New event: Game night, Saturday at 20:00. React ✅, ❔ or ❌, or send <code>!event rsvp gamenight going</code>",
            ],
            ["Mia", "<code>!event rsvp gamenight going</code>"],
            ["Ben", "<code>!event rsvp gamenight going</code>"],
        ])
        let me = null
        const base = ["Mia", "Ben", "Lea"],
            whoEl = $("who"),
            youChip = document.createElement("i"),
            whoTxt = document.createElement("span")
        youChip.className = "av"
        youChip.style.setProperty("--h", String(HUES.You))
        youChip.title = "You"
        youChip.textContent = "Y"
        whoEl.replaceChildren(
            ...base.map((w) => {
                const av = document.createElement("i")
                av.className = "av"
                av.style.setProperty("--h", String(HUES[w]))
                av.title = w
                av.textContent = w[0]
                return av
            }),
            whoTxt,
        )
        const up = () => {
            const going = me === "going"
            if (going && !youChip.isConnected) whoEl.prepend(youChip)
            else if (!going && youChip.isConnected) youChip.remove()
            const count = base.length + (going ? 1 : 0)
            whoTxt.textContent = `${count} going${me === "maybe" ? ", you might" : ""}`
        }
        up()
        d.querySelectorAll(".seg button").forEach((b) => {
            b.onclick = () => {
                if (me === b.dataset.v) return
                me = b.dataset.v
                d.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
                up()
                M(lg, "You", `<code>!event rsvp gamenight ${me}</code>`)
            }
        })
        const remBtn = $("dgo")
        remBtn.onclick = () => {
            if (remBtn.disabled) return
            remBtn.disabled = true
            M(lg, "", "Saturday, 19:30", "sys")
            M(lg, "NeonFlux", "Reminder: Game night starts in 30 minutes")
        }
    },
    pro(d, ctx, scope) {
        const lg = room(
            d,
            "pro",
            "Change Ana's page and watch",
            '<label class="sl">Bio<input type="text" id="pa" value="I build tiny robots" maxlength="120"></label><label class="sl">Link<input type="text" id="pl" value="ana.example" maxlength="60"></label><div class="row seg" role="group" aria-label="Accent color"><button data-c="#6ea0ff" aria-pressed="true">Blue</button><button data-c="#b07fff" aria-pressed="false">Purple</button><button data-c="#ff7ac0" aria-pressed="false">Pink</button></div>',
            "Ana's page",
            '<div class="pfc" id="pfc"><i class="av big" style="--h:230">A</i><b>Ana</b><span id="pA"></span><a id="pL"></a><div class="pfm"><em>Showcase</em><div class="pfg"><i style="background-image:url(/art/neonflux-bot.webp)"><span>Tiny robot</span></i><i style="background-image:url(/art/b-18-api-book.webp)"><span>Code notebook</span></i><i style="background-image:url(/art/b-13-events-bell.webp)"><span>Brass bell</span></i></div></div></div>',
            ctx,
            scope,
        )
        const up = () => {
            $("pA").textContent = $("pa").value
            $("pL").textContent = $("pl").value
        }
        $("pa").oninput = up
        $("pl").oninput = up
        up()
        d.querySelectorAll(".seg button").forEach((b) => {
            b.onclick = () => {
                if (b.getAttribute("aria-pressed") === "true") return
                d.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
                lg.style.setProperty("--pc", b.dataset.c)
            }
        })
    },
    msg(d, ctx, scope) {
        const lg = room(
            d,
            "msg",
            "Write an announcement now and let it go out later",
            '<label class="sl">Message<input type="text" id="mt" value="Season 3 starts Saturday. Bring friends" maxlength="80"></label><p class="drule">Goes to <code>#announcements</code>, Saturday at 09:00</p><button class="main" id="dgo">Schedule it</button>',
            "<span>#</span> announcements",
            "",
            ctx,
            scope,
        )
        seedMsgs(lg, [
            ["NeonFlux", "The server is moving to new rules on Monday"],
            ["NeonFlux", "Patch notes are up in #updates"],
            ["NeonFlux", "Season 2 ends this week. Thanks for playing"],
        ])
        const go = $("dgo")
        go.onclick = () => {
            if (!go.dataset.s) {
                go.dataset.s = "1"
                go.dataset.t = $("mt").value
                $("mt").disabled = true
                go.textContent = "Jump to Saturday"
                M(lg, "", "Announcement scheduled", "sys")
            } else {
                go.disabled = true
                go.textContent = "Published"
                M(lg, "", "Saturday, 09:00", "sys")
                M(lg, "NeonFlux", esc(go.dataset.t))
            }
        }
    },
    voi(d, ctx, scope) {
        const owners = ["Mia", "Sam", "Ben"]
        let rooms = ["Mia", "Sam"]
        const lg = room(
            d,
            "voi",
            "People join one channel, and each gets a room of their own",
            `<button class="main" id="dgo">Ben joins</button><button class="alt" id="dex">Everyone leaves</button>`,
            "Voice channels",
            "",
            ctx,
            scope,
        )
        lg.classList.add("vt")
        const genEl = document.createElement("div")
        genEl.className = "vc gen"
        genEl.textContent = "Join to create"
        const emptyEl = document.createElement("p")
        emptyEl.className = "vn"
        emptyEl.textContent = "No rooms right now"
        const makeRoom = (r) => {
            const row = document.createElement("div")
            row.className = "vc"
            row.dataset.room = r
            row.innerHTML = `<span>${esc(r + "'s room")}</span><i class="av" style="--h:${HUES[r] ?? 240}">${r[0]}</i>`
            return row
        }
        lg.append(genEl, ...rooms.map(makeRoom))
        const goBtn = $("dgo"),
            exBtn = $("dex")
        const syncBtns = () => {
            goBtn.textContent = rooms.length < owners.length ? `${owners[rooms.length]} joins` : "All three have rooms"
            goBtn.disabled = rooms.length >= owners.length
            exBtn.disabled = rooms.length === 0
        }
        syncBtns()
        goBtn.onclick = () => {
            if (rooms.length >= owners.length) return
            const next = owners[rooms.length]
            rooms.push(next)
            if (emptyEl.isConnected) emptyEl.remove()
            lg.append(makeRoom(next))
            syncBtns()
        }
        exBtn.onclick = () => {
            if (!rooms.length) return
            rooms = []
            lg.querySelectorAll(".vc:not(.gen)").forEach((el) => el.remove())
            if (!emptyEl.isConnected) lg.append(emptyEl)
            syncBtns()
        }
    },
}

function modBlock() {
    return `<section class="sec pad"><p class="exm">Example</p><h2>Warn Sam and see what the limit does</h2><p class="lead">Move the numbers and press Warn Sam</p>
<div class="sim sim3"><div class="ring" id="ring"><svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="rg" x1="0" x2="1"><stop offset="0" stop-color="#6ea0ff"/><stop offset="1" stop-color="#b07fff"/></linearGradient></defs><g id="segs"></g></svg><div class="ava"><b id="sam">Sam</b><span id="samst">No warnings</span></div></div>
<div class="ctrl"><div class="slr"><label class="sl">Warnings<output id="oW">3</output><input id="iW" type="range" min="2" max="20" value="3"></label><label class="sl">In days<output id="oD">30</output><input id="iD" type="range" min="1" max="365" value="30"></label><label class="sl">Timeout<output id="oT">1 hour</output><input id="iT" type="range" min="0" max="5" value="2"></label></div><p class="say2" id="say2"></p><p class="cmd" id="cmd"></p><div class="acts"><button class="main" id="warn">Warn Sam</button><button class="again" id="reset">Start again</button></div></div><div class="cw"><div class="cwh"><span>#</span> staff-log</div><div class="cwb" id="mfeed"></div></div></div>
<div class="steps" id="steps"><div class="st">Your permission is checked first</div><div class="st">The case is saved with your reason</div><div class="st">Sam gets a DM saying why</div><div class="st">It goes to the staff log</div></div></section>`
}

function modInit(ctx, scope) {
    const T_ = [
        ["10m", "10 minutes"],
        ["30m", "30 minutes"],
        ["1h", "1 hour"],
        ["2h", "2 hours"],
        ["1d", "1 day"],
        ["7d", "7 days"],
    ]
    let n = 0,
        cs = 41,
        out = false,
        busy = false,
        modGen = 0,
        lastN = -1
    const iW = $("iW"),
        iD = $("iD"),
        iT = $("iT"),
        ring = $("ring"),
        segs = $("segs"),
        feed = $("mfeed"),
        warnBtn = $("warn"),
        resetBtn = $("reset")
    let segCircles = []
    const draw = () => {
        const N = +iW.value
        if (N !== lastN) {
            lastN = N
            const C = 2 * Math.PI * 44,
                gap = N > 10 ? 1.2 : 2.4,
                len = C / N - gap
            const frag = document.createDocumentFragment()
            segCircles = Array.from({ length: N }, (_, i) => {
                const c = document.createElementNS("http://www.w3.org/2000/svg", "circle")
                c.setAttribute("cx", "50")
                c.setAttribute("cy", "50")
                c.setAttribute("r", "44")
                c.setAttribute("stroke-dasharray", `${len} ${C - len}`)
                c.setAttribute("stroke-dashoffset", String(-i * (C / N)))
                frag.append(c)
                return c
            })
            segs.replaceChildren(frag)
        }
        for (let i = 0; i < segCircles.length; i++) segCircles[i].classList.toggle("on", i < n)
        $("oW").textContent = N
        $("oD").textContent = iD.value
        $("oT").textContent = T_[+iT.value][1]
        $("say2").textContent =
            `A timeout of ${T_[+iT.value][1]} after ${N} warnings in ${iD.value} day${iD.value == 1 ? "" : "s"}`
        $("cmd").textContent = `!mod warn-limit ${N} ${iD.value} ${T_[+iT.value][0]}`
        $("samst").textContent = out ? `Timed out, ${out}` : n ? `${n} of ${N} warnings` : "No warnings"
    }
    const stepEls = [...$("steps").children]
    const say = (who, t) => M(feed, who, t)
    const seedLog = () => {
        seedMsgs(feed, [
            ["NeonFlux", "Case #39: Timeout of @Alex for 10 minutes. Reason: Arguing in #general"],
            ["NeonFlux", "Case #40: Warning of @Alex. Reason: Spam in #general"],
            ["Mod", "Alex has been told. Keeping an eye on it"],
        ])
    }
    seedLog()
    const warn = () => {
        if (busy || out) return
        const turn = ++modGen
        busy = true
        warnBtn.dataset.busy = "true"
        stepEls.forEach((s) => s.classList.remove("on"))
        const d = ctx.getMotion() ? 260 : 0
        stepEls.forEach((s, i) =>
            scope.later(
                () => {
                    if (turn !== modGen || !s.isConnected) return
                    s.classList.add("on")
                },
                i * d,
                ctx.getMotion,
            ),
        )
        scope.later(
            () => {
                if (turn !== modGen || !feed.isConnected) return
                n++
                const hit = n >= +iW.value
                say(
                    "NeonFlux",
                    `Case #${cs}: Warning of @Sam. Reason: Spam in #general. Sam got a DM saying why${hit ? `. Warning limit reached, see case #${cs + 1}` : ""}`,
                )
                cs++
                if (hit) {
                    out = T_[+iT.value][1]
                    ring.classList.add("out")
                    say(
                        "NeonFlux",
                        `Case #${cs}: Timeout of @Sam for ${T_[+iT.value][1]}. Reason: Automatic: ${iW.value} warnings in ${iD.value} day${iD.value == 1 ? "" : "s"}`,
                    )
                    cs++
                }
                if (ctx.getMotion()) {
                    ring.classList.remove("boom")
                    const r = ring.getBoundingClientRect()
                    ring.classList.add("boom")
                    ctx.ripple(r.left + r.width / 2, r.top + r.height / 2)
                }
                draw()
                warnBtn.disabled = Boolean(out)
            },
            d * 2,
            ctx.getMotion,
        )
        scope.later(
            () => {
                if (turn !== modGen) return
                busy = false
                delete warnBtn.dataset.busy
            },
            d * 3,
            ctx.getMotion,
        )
    }
    ;[iW, iD, iT].forEach((x) =>
        x.addEventListener("input", () => {
            if (+iW.value <= n && !out) n = Math.max(0, +iW.value - 1)
            draw()
        }),
    )
    warnBtn.addEventListener("click", warn)
    resetBtn.addEventListener("click", () => {
        scope.clear()
        modGen++
        busy = false
        delete warnBtn.dataset.busy
        n = 0
        out = false
        ring.classList.remove("out", "boom")
        feed.innerHTML = ""
        seedLog()
        stepEls.forEach((s) => s.classList.remove("on"))
        warnBtn.disabled = false
        draw()
    })
    draw()
}

function rolesBlock() {
    const m = [
        ["Region", "pick one", ["Europe", "Americas", "Asia"], 1],
        ["Games", "as many as you like", ["Valheim", "Factorio", "Rocket League"], 0],
    ]
    return `<section class="sec pad"><p class="exm">Example</p><h2>Claim a role</h2><p class="lead">This is the member's page on the website. Your card changes as you claim</p>
<div class="mc"><div class="me" id="me"><b>You</b><span class="mej">Member</span><div id="chips"></div></div><div class="mn">${m.map((x, i) => `<div data-s="${String(x[3])}"><h3>${String(x[0])}<small>${String(x[1])}</small></h3>${x[2].map((r) => `<div class="rl"><span>${r}</span><button data-r="${r}" data-m="${i}">Claim</button></div>`).join("")}</div>`).join("")}</div></div>
<button class="again" id="rag">Start again</button><p class="alt2">Prefer chat? Members can react to a message to get the role instead</p></section>`
}

function rolesInit(ctx, scope) {
    const tc = { Europe: "#6ea0ff", Americas: "#b07fff", Asia: "#ff7ac0" }
    const chips = $("chips")
    let gen = 0
    const groupGen = new WeakMap()
    const groupTimer = new WeakMap()
    const sync = () => {
        const on = [...document.querySelectorAll(".rl button.on")]
        const wanted = new Set(on.map((b) => b.dataset.r))
        const existing = new Map()
        for (const el of [...chips.children]) {
            const name = el.dataset.r
            if (!wanted.has(name)) el.remove()
            else existing.set(name, el)
        }
        for (const b of on) {
            const name = b.dataset.r
            if (!existing.has(name)) {
                const em = document.createElement("em")
                em.dataset.r = name
                em.textContent = name
                chips.append(em)
            }
        }
        const reg = on.find((b) => tc[b.dataset.r])
        $("me").style.setProperty("--tc", reg ? tc[reg.dataset.r] : "#5a57e8")
    }
    $("rag").onclick = () => {
        scope.clear()
        gen++
        document.querySelectorAll(".rl button").forEach((b) => {
            b.disabled = false
            b.classList.remove("on", "wait")
            b.textContent = "Claim"
        })
        sync()
    }
    document.querySelectorAll(".rl button").forEach((b) =>
        b.addEventListener("click", () => {
            if (b.disabled || b.classList.contains("wait")) return
            const turn = gen
            const wrap = b.closest("[data-s]"),
                single = wrap.dataset.s === "1",
                was = b.classList.contains("on")
            let gTurn = 0
            if (single) {
                gTurn = (groupGen.get(wrap) || 0) + 1
                groupGen.set(wrap, gTurn)
                scope.cancel(groupTimer.get(wrap))
                wrap.querySelectorAll("button.wait").forEach((x) => {
                    x.disabled = false
                    x.classList.remove("wait")
                    x.textContent = x.classList.contains("on") ? "Drop" : "Claim"
                })
            }
            b.disabled = true
            b.classList.add("wait")
            b.textContent = "Waiting"
            const id = scope.later(
                () => {
                    if (turn !== gen || !b.isConnected) return
                    if (single && groupGen.get(wrap) !== gTurn) return
                    b.disabled = false
                    b.classList.remove("wait")
                    if (single && !was)
                        wrap.querySelectorAll("button.on").forEach((x) => {
                            x.classList.remove("on")
                            x.textContent = "Claim"
                        })
                    b.classList.toggle("on", !was)
                    b.textContent = was ? "Claim" : "Drop"
                    sync()
                },
                520,
                ctx.getMotion,
            )
            if (single) groupTimer.set(wrap, id)
        }),
    )
}

export function demoMarkup(k) {
    return k === "mod" ? modBlock() : k === "roles" ? rolesBlock() : demoBlock()
}

export function initDemo(k, ctx) {
    const scope = createScope()
    if (k === "mod") modInit(ctx, scope)
    else if (k === "roles") rolesInit(ctx, scope)
    else if (DEMO[k]) DEMO[k]($("dm"), ctx, scope)
    return () => scope.clear()
}
