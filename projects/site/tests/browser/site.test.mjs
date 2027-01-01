import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { extname, join } from "node:path"
import { after, before, test } from "node:test"
import { FE, featurePath } from "../../src/features.js"

// Runs the scripts of the built site in a browser, so build it first. The browser is the one of the dashboard's journeys
const { chromium } = createRequire(new URL("../../../web/package.json", import.meta.url))("playwright")
const dist = new URL("../../dist/", import.meta.url).pathname
const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
}
const PHONE = { width: 390, height: 844 },
    TABLET = { width: 1000, height: 800 },
    DESKTOP = { width: 1440, height: 900 }
let server, browser, origin

before(async () => {
    // The page's own rule for scripts applies here too, except that this address has no HTTPS
    const policy = /Content-Security-Policy: (.*)/
        .exec(await readFile(join(dist, "_headers"), "utf8"))[1]
        .replace(/;? upgrade-insecure-requests/, "")
    const answer = async (request, response) => {
        const { pathname } = new URL(request.url, "http://localhost")
        const file = join(dist, pathname.endsWith("/") ? `${pathname}index.html` : pathname)
        const body = await readFile(file).catch(() => null)
        if (!body) return response.writeHead(404).end()
        response
            .writeHead(200, {
                "content-type": types[extname(file)] ?? "application/octet-stream",
                "content-security-policy": policy,
            })
            .end(body)
    }
    server = createServer((request, response) => void answer(request, response)).listen(0, "127.0.0.1")
    await new Promise((ready) => server.once("listening", ready))
    origin = `http://127.0.0.1:${server.address().port}`
    browser = await chromium.launch({
        args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    })
})
after(async () => {
    await browser?.close()
    server?.close()
    server?.closeAllConnections()
})

/** Opens a page and fails the test at its end when a script of the page threw. `still` turns the animations off first, and `ahead` runs in the page
 *  before its own scripts */
async function open(t, path, viewport, { still = true, routes = {}, ahead } = {}) {
    const context = await browser.newContext({ viewport, reducedMotion: still ? "reduce" : "no-preference" }),
        page = await context.newPage(),
        errors = []
    // A busy machine without a graphics card draws the box at three frames a second, and takes about 15 s to open it
    page.setDefaultTimeout(60_000)
    page.on("pageerror", (error) => errors.push(error.message))
    for (const [pattern, handler] of Object.entries(routes)) await page.route(pattern, handler)
    if (ahead) await page.addInitScript(ahead)
    await page.goto(origin + path)
    t.after(async () => {
        await context.close()
        assert.deepEqual(errors, [], path)
    })
    return page
}
const isStill = (page) => page.evaluate(() => document.documentElement.hasAttribute("data-still"))
const switchSays = (page) => page.locator("#tog").getAttribute("aria-checked")

test("The search finds a command by its name on a phone and on a desktop, and Enter opens its guide", async (t) => {
    for (const viewport of [PHONE, DESKTOP]) {
        const page = await open(t, "/docs/", viewport)
        await page.locator("#find").click()
        await page.locator("#q").fill("!temprole add")
        await page.locator("#hits code").first().waitFor()
        assert.match(await page.locator("#hits a").first().textContent(), /!temprole add/)
        await page.keyboard.press("Enter")
        await page.waitForURL("**/docs/features/roles/**")
    }
})

test("The search still finds commands without its text index, and asks again for a command list that failed", async (t) => {
    let asked = 0
    const page = await open(t, "/docs/", DESKTOP, {
        routes: {
            "**/pagefind/**": (route) => route.abort(),
            "**/docs/commands.json": (route) => (asked++ ? route.continue() : route.abort()),
        },
    })
    await page.keyboard.press("/")
    await page.locator("#q").fill("!jail")
    await page.waitForFunction(() => document.getElementById("state").textContent)
    await page.locator("#q").fill("!jail s")
    await page.locator("#hits code").first().waitFor()
    assert.equal(asked, 2)
    assert.notEqual(await page.locator("#state").textContent(), "")
})

test("A pressed command is copied and says so, and is selected where the browser refuses", async (t) => {
    for (const [path, button, shown] of [
        ["/docs/features/roles/", ".prose .takes:visible", "data-said"],
        ["/features/roles/", "[data-copy]", null],
    ])
        for (const allowed of [true, false]) {
            const page = await open(t, path, PHONE)
            await page.evaluate((fine) => {
                const writeText = (text) => {
                    globalThis.taken = text
                    return fine ? Promise.resolve() : Promise.reject(new Error("Not allowed"))
                }
                Object.defineProperty(navigator, "clipboard", { value: { writeText } })
            }, allowed)
            if (shown) await page.evaluate(() => document.querySelector('.ways-to input[value="chat"]').click())
            const target = page.locator(button).first(),
                word = allowed ? "Copied" : "Selected"
            await target.click()
            await page.locator("body > [role=status]", { hasText: allowed ? "Copied" : "selected" }).waitFor({
                state: "attached",
            })
            assert.equal(shown ? await target.getAttribute(shown) : await target.textContent(), word)
            const taken = await page.evaluate(() => globalThis.taken)
            assert.match(taken, /^!/)
            if (!allowed) assert.equal(await page.evaluate(() => getSelection().toString().trim()), taken)
        }
})

test("A search that fits no command says so, in a guide, on the page with all commands and among the features", async (t) => {
    for (const [path, field] of [
        ["/docs/features/moderation/", ".cmd-find input"],
        ["/docs/commands/", ".narrow input"],
        ["/features/", "[data-finder] input"],
    ]) {
        const page = await open(t, path, PHONE)
        const said = page.locator("[data-none]")
        assert.equal(await said.getAttribute("role"), "status")
        await page.locator(field).fill("zzz")
        assert.notEqual(await said.textContent(), "", path)
        await page.locator(field).fill("a")
        assert.equal(await said.textContent(), "", path)
    }
})

test("Marking another entry as the current one moves nothing in the outline, the menu or the footer", async (t) => {
    const page = await open(t, "/docs/features/verification/", DESKTOP)
    await page.evaluate(() => document.fonts.ready)
    for (const [list, current] of [
        [".outline a", "true"],
        [".side details[open] a", "page"],
        [".foot li a", "page"],
    ]) {
        const moved = await page.evaluate(
            ([selector, value]) => {
                const links = [...document.querySelectorAll(selector)],
                    words = document.createRange(),
                    // Where the words are, since a wider one that still fits is a shift as well
                    places = () =>
                        links
                            .map((link) => {
                                words.selectNodeContents(link)
                                return JSON.stringify([...words.getClientRects()])
                            })
                            .join()
                for (const link of links) link.removeAttribute("aria-current")
                const calm = places(),
                    plain = links.map((link) => getComputedStyle(link).color)
                return links.map((link, index) => {
                    link.setAttribute("aria-current", value)
                    const answer = { moved: places() !== calm, seen: getComputedStyle(link).color !== plain[index] }
                    link.removeAttribute("aria-current")
                    return answer
                })
            },
            [list, current],
        )
        assert.ok(moved.length > 2, list)
        assert.deepEqual(
            [...new Set(moved.map((entry) => JSON.stringify(entry)))],
            ['{"moved":false,"seen":true}'],
            list,
        )
    }
})

test("Names in the guides wrap after a separator and never in the middle of a word", async (t) => {
    const page = await open(t, "/docs/", DESKTOP)
    for (const path of ["features/mcp", "features/link-previews", "commands", "nightly/self-hosting/docker-compose"]) {
        await page.goto(`${origin}/docs/${path}/`)
        for (const width of [1440, 1024, 768, 390]) {
            await page.setViewportSize({ width, height: 900 })
            // The page has the new width only in its next frame
            await page.evaluate(async () => {
                await document.fonts.ready
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
            })
            const { split, wide } = await page.evaluate(() => {
                const found = [],
                    range = document.createRange(),
                    walker = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT)
                for (const details of document.querySelectorAll("main details")) details.open = true
                for (let node; (node = walker.nextNode());) {
                    if (node.parentElement.closest("pre, script, style")) continue
                    let line
                    for (let at = 0; at < node.data.length; at++) {
                        range.setStart(node, at)
                        range.setEnd(node, at + 1)
                        const top = range.getClientRects()[0]?.top
                        if (top === undefined) continue
                        if (line !== undefined && top > line + 6 && /\w\w/.test(node.data.slice(at - 1, at + 1)))
                            found.push(`${node.data.slice(0, at)}|${node.data.slice(at)}`)
                        line = top
                    }
                }
                return { split: found, wide: document.documentElement.scrollWidth > innerWidth }
            })
            assert.deepEqual(split, [], `${path} at ${width}`)
            assert.equal(wide, false, `${path} is wider than a screen of ${width}`)
        }
    }
})

test("The ways to the dashboard and the other guides are in the bar, and in the menu where the bar has no room for them", async (t) => {
    for (const viewport of [PHONE, TABLET, DESKTOP]) {
        const small = viewport !== DESKTOP
        for (const path of ["/", "/features/tickets/"]) {
            const page = await open(t, path, viewport)
            assert.equal(await page.locator(".top .cta").isVisible(), !small)
            await page.locator("#fmb").click()
            assert.equal(await page.locator(".fmp-dashboard").isVisible(), small)
        }
        const page = await open(t, "/docs/features/tickets/", viewport)
        assert.equal(await page.locator("#bar .cta").isVisible(), !small)
        if (viewport === PHONE) await page.locator("#menu").click()
        assert.equal(await page.locator(".side-links a:not(.other-ver)").last().isVisible(), small)
        // The other version of the guides is always one of the two ways
        assert.equal(await page.locator("#ver summary").isVisible(), viewport !== PHONE)
        assert.equal(await page.locator(".side-links .other-ver").first().isVisible(), viewport === PHONE)
    }
})

test("The animations switch keeps its choice, also on a page the browser brings back", async (t) => {
    // A small window, since the moving light is drawn without a graphics card here
    const check = async (path) => {
        const page = await open(t, path, PHONE, { still: false })
        assert.equal(await switchSays(page), "true")
        await page.locator("#tog").press("Enter")
        assert.equal(await isStill(page), true)
        await page.reload()
        assert.deepEqual([await isStill(page), await switchSays(page)], [true, "false"])
        // Another page turned them on again, and Back shows this one as it was left
        await page.evaluate(() => {
            localStorage.setItem("nf.motion", "on")
            dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
        })
        assert.deepEqual([await isStill(page), await switchSays(page)], [false, "true"], path)
    }
    await Promise.all(["/docs/questions/", "/features/tickets/", "/404.html"].map(check))
})

test("The box comes out of its door by itself, also when the graphics driver takes longer for it than for the door", async (t) => {
    const page = await open(t, "/", PHONE, {
        still: false,
        ahead: () => {
            const DONE = 0x91b1,
                texts = new WeakMap(),
                late = new Set(),
                start = performance.now()
            let door = false
            const wrap = (name, act) => {
                const real = Reflect.get(WebGL2RenderingContext.prototype, name)
                Reflect.set(WebGL2RenderingContext.prototype, name, function (...given) {
                    return act(() => Reflect.apply(real, this, given), ...given)
                })
            }
            wrap("shaderSource", (go, shader, text) => {
                texts.set(shader, text)
                go()
            })
            wrap("attachShader", (go, program, shader) => {
                // The first program that knows the picture of the box is the one of the door
                if (door) late.add(program)
                door ||= texts.get(shader).includes("sampler2D SHAPE")
                go()
            })
            wrap("getExtension", (go, name) =>
                name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: DONE } : go(),
            )
            wrap("getProgramParameter", (go, program, what) =>
                what === DONE ? !late.has(program) || performance.now() - start > 4500 : go(),
            )
        },
    })
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    assert.equal(await page.locator("#box[data-open]").count(), 0, "Nobody has touched it")
})

test("The homepage opens its box, shows pictures while the browser has taken its canvas and moves again after", async (t) => {
    const page = await open(t, "/", PHONE, { still: false })
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await page.locator("#box").click()
    await page.locator("#box[data-open]").waitFor({ state: "attached" })
    const picture = page.locator("#things img").first()
    assert.equal(await picture.isVisible(), false)
    await page.evaluate(() => {
        globalThis.taken = document.getElementById("flux").getContext("webgl2").getExtension("WEBGL_lose_context")
        globalThis.taken.loseContext()
    })
    await picture.waitFor({ state: "visible" })
    // The switch cannot bring the drawing back, so the pictures stay
    await page.locator("#tog").press("Enter")
    assert.equal(await picture.isVisible(), true)
    await page.evaluate(() => globalThis.taken.restoreContext())
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    assert.deepEqual([await isStill(page), await switchSays(page)], [false, "true"])
})

test("The box opens once everything lies in it, and waits for pictures that are late", async (t) => {
    let arrive
    const late = new Promise((done) => (arrive = done))
    const page = await open(t, "/", PHONE, {
        still: false,
        routes: { "**/art/things/*": async (route) => (await late, route.continue()) },
    })
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await page.locator("#box").click()
    await page.locator("#box[data-open]").waitFor({ state: "attached" })
    await page.waitForTimeout(1200)
    const claim = () => page.locator("#claim").evaluate((line) => getComputedStyle(line).opacity)
    assert.equal(await claim(), "1", "It opened empty")
    arrive()
    await page.waitForFunction(() => getComputedStyle(document.getElementById("claim")).opacity === "0")
})

test("The name of a thing that is pointed at never changes its side while it shows", async (t) => {
    const page = await open(t, "/", DESKTOP, { still: false })
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await page.locator("#box").click()
    await page.waitForFunction(() => document.querySelectorAll("#things a:not([data-out])").length === 0)
    await page.evaluate(() => {
        globalThis.jumps = []
        new MutationObserver((changes) => {
            for (const { target } of changes)
                if (Number(getComputedStyle(target.querySelector("span")).opacity) > 0.02)
                    globalThis.jumps.push(target.dataset.key)
        }).observe(document.getElementById("things"), { subtree: true, attributeFilter: ["data-left"] })
    })
    for (const thing of (await page.locator("#things a").all()).slice(0, 6)) {
        const { x, y, width, height } = await thing.boundingBox()
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.waitForTimeout(350)
    }
    assert.deepEqual(await page.evaluate(() => globalThis.jumps), [])
})

test("The beacon around the box is asked for with its lamp on once it is pointed at, and not before", async (t) => {
    const page = await open(t, "/", DESKTOP, { still: false })
    const asked = []
    page.on("request", (request) => request.url().endsWith("/art/lit/beacon.avif") && asked.push(request.url()))
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    // Without a pointer, which the things would pass under on their way out
    await page.locator("#box").evaluate((box) => box.click())
    await page.waitForFunction(() => document.querySelectorAll("#things a:not([data-out])").length === 0)
    assert.equal(asked.length, 0)
    const { x, y, width, height } = await page.locator('#things a[data-lit="/art/lit/beacon.avif"]').boundingBox()
    const lit = page.waitForResponse((answer) => answer.url().endsWith("/art/lit/beacon.avif"))
    await page.mouse.move(x + width / 2, y + height / 2)
    assert.equal((await lit).status(), 200)
    // Pointed at once more, it has what it needs
    await page.mouse.move(2, 2)
    await page.waitForTimeout(300)
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.waitForTimeout(300)
    assert.equal(asked.length, 1)
})

test("The conductor is alive at his door and in the footer, and rests as a picture with the animations off", async (t) => {
    const page = await open(t, "/", DESKTOP, { still: false })
    for (const place of await page.locator("[data-conductor]").all()) {
        // He moves, so nobody can wait for him to stand still
        await place.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }))
        await place.locator("[data-fx-face] canvas").waitFor()
    }
    const still = await open(t, "/features/", DESKTOP)
    const resting = still.locator("[data-conductor]")
    await resting.scrollIntoViewIfNeeded()
    await resting.locator("[data-fx-mascot]").waitFor()
    assert.equal(await resting.locator("canvas").count(), 0)
})

test("The door and its conductor are ready before anybody scrolls to them, and stay so", async (t) => {
    const page = await open(t, "/", DESKTOP, { still: false }),
        face = page.locator("#fluxerly [data-fx-face] canvas")
    // Half a screen before the section comes into sight
    await page.evaluate(() => {
        const top = document.getElementById("fluxerly").getBoundingClientRect().top + scrollY
        scrollTo({ top: top - innerHeight * 1.5, behavior: "instant" })
    })
    await face.waitFor({ state: "attached" })
    await page.waitForFunction(() => document.documentElement.classList.contains("doored"))
    const first = await face.elementHandle()
    for (const block of ["center", "end", "center"]) {
        const place = block === "end" ? "main h1, h1" : "#fluxerly"
        await page
            .locator(place)
            .first()
            .evaluate((element, to) => element.scrollIntoView({ block: to, behavior: "instant" }), block)
        await page.waitForTimeout(400)
    }
    assert.equal(await first.evaluate((canvas) => canvas.isConnected), true, "He was made again on the way back")
})

test("A swipe opens the box and the next one leads on to the evening, however short, and swipes back close it again", async (t) => {
    const context = await browser.newContext({
        viewport: PHONE,
        hasTouch: true,
        isMobile: true,
        reducedMotion: "no-preference",
    })
    t.after(() => context.close())
    const page = await context.newPage(),
        finger = await context.newCDPSession(page)
    await page.goto(`${origin}/`)
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    const swipe = async (up) => {
        const touch = (type, y) =>
            finger.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] })
        await touch("touchStart", 420)
        for (let step = 1; step <= 4; step++) await touch("touchMove", 420 - (up * step) / 4)
        await touch("touchEnd")
        // Where the page stands once it has not moved for a while
        return page.evaluate(
            () =>
                new Promise((done) => {
                    let last = scrollY,
                        since = performance.now()
                    const look = () => {
                        if (scrollY !== last) [last, since] = [scrollY, performance.now()]
                        if (performance.now() - since > 500) done(Math.round(scrollY))
                        else requestAnimationFrame(look)
                    }
                    look()
                }),
        )
    }
    const evening = await page.evaluate(() => document.querySelector("#evening .window").getBoundingClientRect().top),
        isOpen = () => page.evaluate(() => document.getElementById("box").hasAttribute("data-open"))
    assert.deepEqual(
        [await swipe(24), await isOpen()],
        [0, true],
        "One short swipe opens the box, and the page stays where it is",
    )
    const down = await swipe(24)
    assert.ok(down > 100 && down < evening, "The next one leads to the evening")
    const on = await swipe(200)
    assert.ok(on > down + 60, "From there the page scrolls with the finger")
    await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), down)
    assert.deepEqual([await swipe(-24), await isOpen()], [0, true], "A swipe back leads to the open box")
    assert.deepEqual([await swipe(-24), await isOpen()], [0, false], "And one more closes it")
})

/** Runs in the page: How many pixels the small lights in a part of the second picture stand above or below those in the first */
async function apart([shots, { width, height }]) {
    const [first, second] = await Promise.all(
        shots.map(async ({ shot, top }) => {
            const bytes = Uint8Array.from(atob(shot), (letter) => letter.charCodeAt(0)),
                picture = await createImageBitmap(new Blob([bytes])),
                brush = new OffscreenCanvas(width, height).getContext("2d")
            brush.drawImage(picture, 0, -top)
            const { data } = brush.getImageData(0, 0, width, height)
            // Only what is brighter than the space around it, so no wide light counts
            return Float32Array.from({ length: width * height }, (_, i) => {
                const around = [i - 5, i + 5, i - 5 * width, i + 5 * width].map((at) => data[at * 4] ?? 255)
                return Math.max(0, data[i * 4] - Math.max(...around) - 4)
            })
        }),
    )
    const alike = (by) => {
        let both = 0,
            one = 0,
            other = 0
        for (let y = Math.max(0, -by); y < height - Math.max(0, by); y++)
            for (let x = 0; x < width; x++) {
                const a = first[y * width + x],
                    b = second[(y + by) * width + x]
                both += a * b
                one += a * a
                other += b * b
            }
        return both / Math.sqrt(one * other || 1)
    }
    const ways = Array.from({ length: 161 }, (_, i) => i - 80)
    return ways.reduce((best, by) => (alike(by) > alike(best) ? by : best), 0)
}

test("The stars behind the homepage keep their place in the page wherever it scrolls to", async (t) => {
    // The closed box leaves the scrolling to the browser
    const page = await open(t, "/#no-access", PHONE, { still: false })
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await page.addStyleTag({ content: ".stage > :not(canvas), .top { visibility: hidden !important }" })
    const shots = []
    for (const y of [0, 40, 150]) {
        await page.evaluate((top) => scrollTo({ top, behavior: "instant" }), y)
        await page.waitForTimeout(500)
        shots.push({ shot: (await page.screenshot()).toString("base64"), top: 160 - y })
    }
    const part = { width: PHONE.width, height: 200 }
    const away = [
        await page.evaluate(apart, [[shots[0], shots[1]], part]),
        await page.evaluate(apart, [[shots[1], shots[2]], part]),
        await page.evaluate(apart, [[shots[0], { ...shots[0], top: shots[0].top - 30 }], part]),
    ]
    // On a busy machine the drawing gives up some of its detail in between, and the stars land up to a pixel beside where they were
    assert.ok(away[0] <= 1 && away[1] <= 1, `The stars moved: ${away.join(", ")}`)
    assert.equal(away[2], 30, "The comparison sees stars that moved")
})

test("The page moves between the box and the evening in the same frame as the drawing behind it", async (t) => {
    const page = await open(
        t,
        "/",
        { width: 640, height: 420 },
        {
            still: false,
            // Where every frame finds the page before anything else runs in it, and where a script last left it
            ahead: () => {
                globalThis.frames = []
                const scroll = globalThis.scrollTo.bind(globalThis)
                let left = 0
                globalThis.scrollTo = (...way) => {
                    scroll(...way)
                    left = scrollY
                }
                const look = () => {
                    globalThis.frames.push({ found: scrollY, left })
                    requestAnimationFrame(look)
                }
                requestAnimationFrame(look)
            },
        },
    )
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await page.mouse.move(320, 400)
    await page.mouse.wheel(0, 100)
    await page.locator("#box[data-open]").waitFor({ state: "attached" })
    await page.waitForTimeout(600)
    for (const way of [100, -100]) {
        const past = await page.evaluate(() => globalThis.frames.length)
        await page.mouse.wheel(0, way)
        // Until it rests there
        await page.waitForFunction((down) => {
            const last = globalThis.frames.slice(-5).map(({ found }) => found)
            return last.every((y) => y === last[0]) && (down ? last[0] > 100 : last[0] === 0)
        }, way > 0)
        const frames = await page.evaluate((from) => globalThis.frames.slice(from), past)
        assert.ok(new Set(frames.map(({ found }) => found)).size > 3, "It moves in steps and does not jump")
        for (const { found, left } of frames)
            assert.ok(Math.abs(found - left) < 1, `The page went to ${found} by itself`)
    }
})

test("Whoever writes in the evening's chat gets the level the bot would give", async (t) => {
    const page = await open(t, "/", DESKTOP)
    const text = page.locator("#evening [data-text]")
    await text.scrollIntoViewIfNeeded()
    // The chat's own script arrives when the page nears it
    await page.locator("#evening .typing").waitFor({ state: "attached" })
    for (const words of ["one", "two", "three", "four", "five", "six", "!rank"]) {
        await text.fill(words)
        await text.press("Enter")
    }
    await page.locator("#evening .say", { hasText: "level 1 with 105 XP" }).waitFor()
})

test("The title of every feature page stays on a phone's screen, also beside a wide object", async (t) => {
    const page = await open(t, "/features/", PHONE)
    for (const feature of FE) {
        await page.goto(origin + featurePath(feature))
        for (const width of [320, 390]) {
            await page.setViewportSize({ width, height: 844 })
            const end = await page.evaluate(async () => {
                await document.fonts.ready
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
                const range = document.createRange()
                range.selectNodeContents(document.querySelector("h1"))
                return Math.max(...[...range.getClientRects()].map((line) => line.right))
            })
            assert.ok(end <= width, `${feature.d} ends at ${end} on a screen of ${width}`)
        }
    }
})

test("Quick knocks on the empty box are one knock, and the next one after it is heard again", async (t) => {
    const page = await open(t, "/404.html", DESKTOP, { still: false }),
        reply = page.locator("#reply"),
        knock = (times) =>
            page.locator("#knock").evaluate((box, n) => {
                for (let i = 0; i < n; i++) box.click()
            }, times)
    await knock(12)
    assert.equal(await reply.textContent(), "Nobody home")
    await page.waitForFunction(() => !document.getElementById("knock").classList.contains("hit"))
    await page.waitForTimeout(400)
    await knock(12)
    assert.equal(await reply.textContent(), "Still empty")
})
test("The keyboard opens the box and goes on to the link above it, since an open box has nothing left to press", async (t) => {
    const page = await open(t, "/", DESKTOP, { still: false }),
        box = page.locator("#box")
    await page.waitForFunction(() => document.documentElement.classList.contains("boxed"))
    await box.focus()
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => document.activeElement.id === "own")
    assert.equal(await box.evaluate((button) => button.inert), true)
})

test("The lifebuoy hangs beside the words of a ticket and is out of sight for everyone else", async (t) => {
    const page = await open(t, "/features/tickets/", PHONE),
        example = page.locator(".ex-tic"),
        buoy = page.locator(".hook img")
    await example.scrollIntoViewIfNeeded()
    const edges = () =>
        page.evaluate(() => {
            const range = document.createRange()
            range.selectNodeContents(document.querySelector(".seen .room:not([hidden]) .say p span"))
            const hook = document.querySelector(".hook").getBoundingClientRect(),
                ring = document.querySelector(".hook img").getBoundingClientRect()
            return { words: range.getBoundingClientRect().right, left: ring.left, hidden: ring.bottom <= hook.top }
        })
    await buoy.waitFor()
    const { words, left, hidden } = await edges()
    assert.ok(left > words && !hidden, `The lifebuoy starts at ${left}, the words end at ${words}`)
    await example.getByRole("button", { name: "Others" }).click()
    for (let tries = 0; !(await edges()).hidden; tries++) {
        assert.ok(tries < 40, "The lifebuoy still hangs there for people who cannot see the ticket")
        await page.waitForTimeout(50)
    }
})

test("Every example on a feature page answers to its first button", async (t) => {
    for (const feature of FE) {
        const page = await open(t, featurePath(feature), PHONE)
        const example = page.locator("[data-ex]"),
            button = example.locator('button:not([aria-pressed="true"]):enabled').first()
        await button.scrollIntoViewIfNeeded()
        const first = await example.innerHTML()
        // The example's own script arrives a moment later
        for (let tries = 0; (await example.innerHTML()) === first; tries++) {
            assert.ok(tries < 50, `${feature.d} does nothing`)
            await button.press("ArrowRight")
            await button.click()
            await page.waitForTimeout(100)
        }
        await page.context().close()
    }
})

test("Everyone who stands on the footer has a shadow under them that ends at the horizon, also after the screen changes", async (t) => {
    for (const [path, count] of [
        ["/", 3],
        ["/docs/", 2],
    ]) {
        const page = await open(t, path, DESKTOP)
        for (const viewport of [DESKTOP, PHONE]) {
            await page.setViewportSize(viewport)
            await page.locator("[data-on-ground]").scrollIntoViewIfNeeded()
            await page.waitForFunction((expected) => {
                const box = (element) => element.getBoundingClientRect()
                const figures = [...document.querySelector("[data-on-ground]").children]
                const shades = [...document.querySelectorAll("[data-shade]")]
                return (
                    figures.length === expected &&
                    shades.length === expected &&
                    figures.every(
                        (figure, i) =>
                            box(figure).width > 40 &&
                            ["left", "top", "width", "height"].every(
                                (side) => Math.abs(box(figure)[side] - box(shades[i])[side]) < 1,
                            ),
                    )
                )
            }, count)
        }
        const shapes = await page.evaluate(() =>
            [".ground", "[data-shades]"].map((part) => {
                const { clipPath, width, height } = getComputedStyle(document.querySelector(part))
                return { clipPath, width, height }
            }),
        )
        assert.match(shapes[0].clipPath, /^ellipse/)
        assert.deepEqual(shapes[1], shapes[0])
    }
})

/** Runs in the page: Which areas of the footer the light between two pictures of the screen ends at, and whose color it has there */
async function arrivals(shots) {
    const [lit, plain] = await Promise.all(
        shots.map(async (shot) => {
            const bytes = Uint8Array.from(atob(shot), (letter) => letter.charCodeAt(0)),
                picture = await createImageBitmap(new Blob([bytes])),
                brush = new OffscreenCanvas(picture.width, picture.height).getContext("2d")
            brush.drawImage(picture, 0, 0)
            return brush
        }),
    )
    const areas = [...document.querySelectorAll(".foot-areas nav")]
    // Light is added to the dark blue of the ground
    const tones = areas.map((area) =>
        getComputedStyle(area)
            .getPropertyValue("--c-rgb")
            .split(" ")
            .map((part, i) => part - [26, 28, 70][i]),
    )
    return areas.flatMap((area) => {
        const { left, top } = area.getBoundingClientRect(),
            [on, off] = [lit, plain].map((brush) => brush.getImageData(left, top - 26, 60, 16).data),
            added = [0, 1, 2].map((part) => {
                let sum = 0
                for (let i = part; i < on.length; i += 4) sum += on[i] - off[i]
                return sum / (on.length / 4)
            })
        if (Math.hypot(...added) < 3) return []
        const alike = tones.map((tone) => tone.reduce((sum, part, i) => sum + part * added[i], 0) / Math.hypot(...tone))
        return [[area, areas[alike.indexOf(Math.max(...alike))]].map((nav) => nav.getAttribute("aria-label"))]
    })
}

test("Where the footer has fewer columns than areas, a current in its own color reaches each area below the first row", async (t) => {
    const page = await open(t, "/docs/", DESKTOP)
    const falls = page.locator(".falls")
    await page.locator(".foot-areas").scrollIntoViewIfNeeded()
    for (const [viewport, below] of [
        [TABLET, ["Play", "Run"]],
        [PHONE, ["Talk", "Play", "Run"]],
    ]) {
        // Tall enough for the whole footer
        await page.setViewportSize({ width: viewport.width, height: 1400 })
        await page.locator(".foot-areas").scrollIntoViewIfNeeded()
        await page.waitForFunction(
            () => document.querySelector(".falls").offsetWidth === document.querySelector(".foot").offsetWidth,
        )
        await page.waitForTimeout(400)
        const shots = [await page.screenshot()]
        await falls.evaluate((canvas) => (canvas.style.visibility = "hidden"))
        shots.push(await page.screenshot())
        assert.deepEqual(
            await page.evaluate(
                arrivals,
                shots.map((shot) => shot.toString("base64")),
            ),
            below.map((name) => [name, name]),
            `${viewport.width} px`,
        )
    }
    await page.setViewportSize(DESKTOP)
    await falls.waitFor({ state: "hidden" })
})

test("Changing an example, a code excerpt or a reader keeps neighboring controls in place", async (t) => {
    const page = await open(t, "/features/moderation/", { width: 820, height: 1180 })
    for (const [path, action, neighbors, answered] of [
        ["/features/moderation/", "[data-warn]", ".target, .target button, .f-type", ".ex-mod.out"],
        ["/features/messages/", "[data-go]", ".ex-do, [data-go], .f-type", ".log .pale"],
        ["/features/help-desk/", "[data-go]", "[data-go], .f-type", "[data-tag]:not([hidden])"],
        ["/features/tickets/", '[value="support"]', ".seen, .elsewhere, .f-type", '[data-eyes="support"]'],
        ["/features/voice/", ".lock", ".lock, .rooms li b", '.lock[aria-pressed="true"]'],
        ["/", "#claim-1", ".claims button, .glass, .origin", '#claim-1[aria-selected="true"]'],
        ["/docs/", '[value="member"]', ".who-am-i, .shelves", '[value="member"]:checked'],
    ]) {
        if (page.url() !== origin + path) await page.goto(origin + path)
        const button = page.locator(action).first()
        await button.scrollIntoViewIfNeeded()
        await page.evaluate(() => document.fonts.ready)
        const measure = () =>
            page.locator(neighbors).evaluateAll((elements) =>
                elements.flatMap((element) => {
                    // Page coordinates without the button's hover animation
                    let x = 0,
                        y = 0
                    for (let box = element; box; box = box.offsetParent) {
                        x += box.offsetLeft
                        y += box.offsetTop
                    }
                    return [x, y, element.offsetWidth, element.offsetHeight]
                }),
            )
        const before = await measure()
        // The example starts when it comes into view. Keep pressing until it answers, including the third warning
        for (let tries = 0; !(await page.locator(answered).count()); tries++) {
            assert.ok(tries < 10, path)
            await button.click()
            const after = await measure()
            assert.ok(
                before.every((value, i) => Math.abs(after[i] - value) <= 1),
                path,
            )
        }
    }
})
