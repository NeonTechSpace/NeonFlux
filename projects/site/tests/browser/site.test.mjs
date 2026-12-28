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

/** Opens a page and fails the test at its end when a script of the page threw. `still` turns the animations off first */
async function open(t, path, viewport, { still = true, routes = {} } = {}) {
    const context = await browser.newContext({ viewport, reducedMotion: still ? "reduce" : "no-preference" }),
        page = await context.newPage(),
        errors = []
    page.setDefaultTimeout(15_000)
    page.on("pageerror", (error) => errors.push(error.message))
    for (const [pattern, handler] of Object.entries(routes)) await page.route(pattern, handler)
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
