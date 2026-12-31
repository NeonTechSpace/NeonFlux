import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, posix } from "node:path"
import { test } from "node:test"
import { buildNav, docsTargets, pageHref, parseStableVersion, versionLinks, versions } from "../src/docs/versions.js"
import { AREAS } from "../src/areas.js"
import { FE, featurePath } from "../src/features.js"
import { GUIDE_ART } from "../src/pictures.js"
import {
    collapseLongCode,
    enableLongCode,
    longCodeLines,
    remarkLongCode,
    shownCodeLines,
} from "../src/docs/long-code.mjs"
import { readCommands } from "../src/docs/commands.js"
import { chatHtml, readChat } from "../src/docs/remark-chat.mjs"
import { breakable } from "../src/docs/breaks.mjs"
import remarkCommands from "../src/docs/remark-commands.mjs"
import { WHO, whoMay } from "../src/docs/who.js"
import { directGuide, matchCommands } from "../src/docs/search.js"
import remarkEntries from "../src/docs/remark-entries.mjs"
import remarkWays from "../src/docs/remark-ways.mjs"
import rehypeTables from "../src/docs/rehype-tables.mjs"

const dist = new URL("../dist/", import.meta.url).pathname
const nightly = { folder: "nightly", channel: "nightly" }
const stable = (folder) => ({ folder, channel: "stable" })
const where = (list) => docsTargets(list).map(({ label, base, alias }) => [label, base, alias])

test("Nightly holds /docs/ until a Stable exists, and its own address still works", () => {
    assert.deepEqual(where([nightly]), [["Nightly", "/docs/", "/docs/nightly/"]])
})

test("The newest Stable takes /docs/, Nightly moves to its own address and old versions keep theirs", () => {
    assert.deepEqual(
        where([nightly, stable("1000.2.0"), stable("1000.10.0"), stable("1001.0.0"), stable("2000.0.0")]),
        [
            ["Stable (2000.0.0)", "/docs/", "/docs/2000.0.0/"],
            ["1001.0.0", "/docs/1001.0.0/", undefined],
            ["1000.10.0", "/docs/1000.10.0/", undefined],
            ["1000.2.0", "/docs/1000.2.0/", undefined],
            ["Nightly", "/docs/nightly/", undefined],
        ],
    )
})

test("Stable docs versions require strict Epoch SemVer folders and reject pre-1000 or v-prefixed names", () => {
    assert.deepEqual(parseStableVersion("1000.0.0"), [1000, 0, 0])
    assert.deepEqual(parseStableVersion("1000.10.0"), [1000, 10, 0])
    assert.deepEqual(parseStableVersion("2000.0.0"), [2000, 0, 0])
    for (const bad of [
        "v1.0.0",
        "v1000.0.0",
        "1.0.0",
        "999.0.0",
        "01000.0.0",
        "1000.01.0",
        "1000.0.01",
        "1000.0.0-nightly.1",
        "nightly",
        "",
    ]) {
        assert.throws(() => parseStableVersion(bad), /Invalid stable docs version folder/, bad)
        assert.throws(() => docsTargets([nightly, stable(bad)]), /Invalid stable docs version folder/, bad)
        assert.throws(
            () => docsTargets([nightly, stable("1000.0.0"), stable(bad)]),
            /Invalid stable docs version folder/,
            bad,
        )
    }
})

test("The version menu keeps the same page when the other version has it, and otherwise opens that version's home", () => {
    const targets = docsTargets([nightly, stable("1000.0.0")])
    const slugs = new Map([
        ["nightly", new Set(["index", "features/new"])],
        ["1000.0.0", new Set(["index"])],
    ])
    const links = versionLinks(targets, slugs, targets[1], "features/new")
    assert.deepEqual(
        links.map((link) => [link.href, link.current]),
        [
            ["/docs/", false],
            ["/docs/nightly/features/new/", true],
        ],
    )
    assert.equal(pageHref(targets[1], "index"), "/docs/nightly/")
})

test("A page missing from the sidebar list, or a listed page with no file, stops the build", () => {
    const meta = (pages) => ({ sections: [{ title: "A", groups: [{ title: "B", pages }] }] })
    const pages = new Map([["a/one", { title: "One" }]])
    assert.throws(() => buildNav(meta(["a/two"]), pages, "x"), /lists a\/two/)
    assert.throws(() => buildNav(meta([]), pages, "x"), /a\/one\.md is missing/)
    assert.deepEqual(buildNav(meta(["a/one"]), pages, "x")[0].groups[0].pages, [{ slug: "a/one", title: "One" }])
})

const pagesIn = (folder) =>
    readdirSync(folder).flatMap((name) => {
        const path = join(folder, name)
        return statSync(path).isDirectory() ? pagesIn(path) : name.endsWith(".html") ? [path] : []
    })

test("Every link inside the built docs reaches a page, and every section link reaches a heading", () => {
    const docs = pagesIn(join(dist, "docs"))
    assert.ok(docs.length > 1)
    const htmlCache = new Map()
    const readCached = (file) => {
        let html = htmlCache.get(file)
        if (html === undefined) {
            html = existsSync(file) ? readFileSync(file, "utf8") : null
            htmlCache.set(file, html)
        }
        return html
    }
    const broken = []
    for (const file of [...docs, join(dist, "index.html")]) {
        const html = readCached(file) ?? ""
        const here = `/${file.slice(dist.length).replace(/index\.html$/, "")}`
        for (const [, href] of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
            if (/^(?:[a-z]+:|\/\/)/.test(href) || href.startsWith("#")) continue
            const [path, anchor] = href.split("#")
            const target = posix.resolve(here, path)
            const page = join(dist, target, "index.html")
            const targetHtml = readCached(page)
            if (targetHtml === null) broken.push(`${here}: ${href}`)
            else if (anchor && !targetHtml.includes(`id="${anchor}"`)) broken.push(`${here}: ${href}`)
        }
    }
    assert.deepEqual(broken, [])
})

test("The built docs have a search index, and alias version prefixes redirect via _redirects instead of stub HTML", () => {
    assert.ok(existsSync(join(dist, "pagefind/pagefind.js")))
    // The version at /docs/ has no pages under its own name, which leads there
    const own = docsTargets(versions)[0].alias
    assert.equal(existsSync(join(dist, own, "index.html")), false)
    assert.equal(existsSync(join(dist, own, "features/tickets/index.html")), false)
    const redirects = readFileSync(join(dist, "_redirects"), "utf8").split("\n")
    assert.ok(redirects.includes(`${own.slice(0, -1)} /docs/ 302`))
    assert.ok(redirects.includes(`${own}* /docs/:splat 302`))
    assert.ok(
        redirects.includes("/features/tickets /features/tickets/ 301"),
        "A page without its slash leads to the page for good",
    )
    assert.doesNotMatch(readFileSync(join(dist, "docs/features/tickets/index.html"), "utf8"), /name="robots"/)
})

test("Docs pages render visible breadcrumbs, safe prefetch speculation rules, and full hub link coverage", () => {
    const docsHomeHtml = readFileSync(join(dist, "docs/index.html"), "utf8")
    const modHtml = readFileSync(join(dist, "docs/features/moderation/index.html"), "utf8")
    const antiNukeHtml = readFileSync(join(dist, "docs/features/anti-nuke/index.html"), "utf8")

    const homeNav = /<nav class="prose-crumbs" aria-label="Breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(docsHomeHtml)?.[1]
    assert.ok(homeNav, "/docs/ is missing visible breadcrumb navigation")
    assert.match(homeNav, /<a href="\/">Home<\/a>/)
    assert.match(homeNav, /<span aria-current="page">Docs<\/span>/)

    const modNav = /<nav class="prose-crumbs" aria-label="Breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(modHtml)?.[1]
    assert.ok(modNav, "/docs/features/moderation/ is missing visible breadcrumb navigation")
    assert.match(modNav, /<a href="\/">Home<\/a>/)
    assert.match(modNav, /<a href="\/docs\/">Docs<\/a>/)
    assert.match(modNav, /<span aria-current="page">Moderation<\/span>/)

    assert.doesNotMatch(modHtml, /<\/aside>\s*<script\b/, "Docs layout must not block parsing between aside and main")

    const specRaw = /<script type="speculationrules">([\s\S]*?)<\/script>/.exec(modHtml)?.[1]
    assert.ok(specRaw, "Missing speculationrules script")
    const spec = JSON.parse(specRaw)
    assert.equal(spec.prerender, undefined, "speculationrules must not wildcard-prerender docs")
    assert.equal(spec.prefetch?.[0]?.eagerness, "moderate")
    const clauses = spec.prefetch?.[0]?.where?.and ?? []
    assert.ok(clauses.some((clause) => clause.not?.selector_matches === "[rel~=nofollow]"))
    assert.ok(
        clauses.some(
            (clause) => Array.isArray(clause.not?.href_matches) && clause.not.href_matches.includes("/docs/nightly/*"),
        ),
    )

    const article = /<article class="prose"[^>]*>([\s\S]*?)<\/article>/.exec(docsHomeHtml)?.[1]
    assert.ok(article, "/docs/ is missing main article")
    const meta = JSON.parse(readFileSync(new URL("../content/docs/nightly/meta.json", import.meta.url), "utf8"))
    const allSlugs = meta.sections.flatMap((section) => section.groups.flatMap((group) => group.pages))
    for (const slug of allSlugs) {
        const expectedHref = `${slug}/`
        assert.ok(
            article.includes(`href="${expectedHref}"`) || article.includes(`href="/docs/${expectedHref}"`),
            `/docs/ hub article is missing visible link to ${slug}`,
        )
    }
    for (const feature of FE) {
        const href = featurePath(feature)
        assert.ok(article.includes(`href="${href}"`), `/docs/ hub article is missing visible link to ${href}`)
    }
    assert.ok(modHtml.includes('href="/features/moderation/"'), "Moderation guide should link to /features/moderation/")
    assert.ok(
        antiNukeHtml.includes('href="/features/protection/"'),
        "Anti-nuke guide should link to /features/protection/",
    )
})

test("A long code block shows its start and keeps the rest for its button", () => {
    const code = (lines) => ({
        type: "code",
        value: Array.from({ length: lines }, (_, line) => `line ${line}`).join("\n"),
    })
    const tree = { type: "root", children: [code(longCodeLines), code(longCodeLines + 1)] }
    remarkLongCode()(tree)
    assert.deepEqual(
        tree.children.map((node) => node.type),
        ["code", "code", "html"],
    )
    assert.equal(tree.children[0].meta, undefined)
    assert.equal(tree.children[1].meta, "collapse")
    assert.match(tree.children[2].value, /Show all 29 lines/)

    const line = { type: "element", tagName: "span", properties: {}, children: [] }
    const node = {
        children: Array.from({ length: longCodeLines + 1 }, () => [line, { type: "text", value: "\n" }]).flat(),
    }
    collapseLongCode.code.call({ options: { meta: { __raw: "collapse" } } }, node)
    const shown = node.children.filter((child) => child.tagName === "span" && !child.properties.class)
    assert.equal(shown.length, shownCodeLines)
    assert.equal(node.children.at(-1).properties.hidden, undefined, "No script is needed to read the entire example")
    assert.equal(
        node.children.at(-1).children.filter((child) => child.tagName === "span").length,
        longCodeLines + 1 - shownCodeLines,
    )
    assert.match(tree.children[2].value, /\bhidden\b/)
    const more = { hidden: true }
    const rest = node.children.at(-1).properties
    enableLongCode({ setAttribute: (name, value) => (rest[name] = value) }, more)
    assert.equal(rest.hidden, "until-found")
    assert.equal(more.hidden, false)
})

test("Tables of sentences or long commands become entries, and tables of short cells stay tables", () => {
    const cell = (value) => ({ type: "tableCell", children: [{ type: "text", value }] })
    const table = (term, text) => ({
        type: "table",
        children: [
            ["Command", "What it does"],
            [term, text],
        ].map((row) => ({ type: "tableRow", children: row.map(cell) })),
    })
    const tree = {
        type: "root",
        children: [table("!a", "Short"), table("!a", "x".repeat(61)), table("x".repeat(37), "Short")],
    }
    remarkEntries()(tree)
    assert.deepEqual(
        tree.children.map((node) => node.type),
        ["table", "entries", "entries"],
    )
})

test("Rendered docs tables wrap in a named region container and mark numeric columns", () => {
    const el = (tagName, children = [], properties = {}) => ({ type: "element", tagName, properties, children })
    const txt = (value) => ({ type: "text", value })
    const tree = {
        type: "root",
        children: [
            el("h2", [txt("Default limits")]),
            el("table", [
                el("thead", [
                    el("tr", [el("th", [txt("Right")]), el("th", [txt("Covers")]), el("th", [txt("Limit")])]),
                ]),
                el("tbody", [
                    el("tr", [el("td", [txt("ban")]), el("td", [txt("Ban and unban")]), el("td", [txt("3")])]),
                    el("tr", [el("td", [txt("kick")]), el("td", [txt("Kick")]), el("td", [txt("15")])]),
                ]),
            ]),
        ],
    }
    rehypeTables()(tree)
    const wrap = tree.children[1]
    assert.equal(wrap.tagName, "div")
    assert.deepEqual(wrap.properties.className, ["table-wrap"])
    assert.equal(wrap.properties.role, "region")
    assert.equal(wrap.properties.ariaLabel, "Default limits table")
    assert.equal(wrap.properties.tabIndex, undefined)
    const table = wrap.children[0]
    const headCells = table.children[0].children[0].children
    const bodyCells = table.children[1].children[0].children
    assert.equal(headCells[0].properties.className, undefined)
    assert.equal(headCells[1].properties.className, undefined)
    assert.deepEqual(headCells[2].properties.className, ["num"])
    assert.deepEqual(bodyCells[2].properties.className, ["num"])
})

test("Tables under the same heading get names of their own", () => {
    const el = (tagName, children = [], properties = {}) => ({ type: "element", tagName, properties, children })
    const txt = (value) => ({ type: "text", value })
    const table = (first) => el("table", [el("thead", [el("tr", [el("th", [txt(first)])])]), el("tbody")])
    const tree = el("div", [
        el("h2", [txt("Who may do what")]),
        table("Command"),
        table("Group"),
        table("Group"),
        el("h2", [txt("Limits")]),
        table("Group"),
    ])
    rehypeTables()(tree)
    assert.deepEqual(
        tree.children.flatMap((node) => node.properties.ariaLabel ?? []),
        [
            "Who may do what table",
            "Who may do what table, by Group",
            "Who may do what table, by Group 2",
            "Limits table",
        ],
    )
})

test("Guide shortcuts resolve against the active version, including commands with arguments", () => {
    const pages = [
        "moderation",
        "leveling",
        "mcp",
        "messages",
        "birthdays",
        "automod",
        "welcome",
        "analytics",
        "first-steps",
        "overview",
        "docker-compose",
        "bot",
    ].map((slug) => ({ slug, title: slug.replaceAll("-", " ") }))
    for (const [query, expected] of [
        ["XP", "leveling"],
        ["token", "mcp"],
        ["bot token", "bot"],
        ["birthday", "birthdays"],
        ["automod", "automod"],
        ["welcome", "welcome"],
        ["!stats on", "analytics"],
        ["!setup welcome", "welcome"],
        ["!publish module on", "messages"],
        ["!health permissions", "first-steps"],
        ["install", "overview"],
        ["Docker Compose", "docker-compose"],
        ["spam", "automod"],
    ])
        assert.equal(directGuide(query, pages)?.slug, expected, query)
    assert.equal(
        directGuide(
            "xp",
            pages.filter(({ slug }) => slug !== "leveling"),
        ),
        undefined,
    )
    assert.equal(directGuide("random phrase", pages), undefined)
})

test("The planner links every hosting path and includes only choices, never credential fields", () => {
    const page = readFileSync(join(dist, "docs/self-hosting/overview/index.html"), "utf8")
    const plan = /<section[^>]*id="install"[^>]*>([\s\S]*?)<\/section>/.exec(page)?.[1]
    assert.ok(plan)
    const inputs = [...plan.matchAll(/<input\b([^>]*)>/g)].map(([, attrs]) => attrs)
    assert.equal(inputs.length, 5)
    for (const attrs of inputs) assert.match(attrs, /type="(?:radio|checkbox)"/)
    for (const route of ["docker-compose", "portainer", "managed-cloud", "backend", "dashboard"])
        assert.ok(plan.includes(`href="/docs/self-hosting/${route}/"`))
    assert.ok(plan.includes("docker-compose.self-hosted.example.yml"))
    assert.match(plan, /data-route="compose"[^>]*>[^<]*<code>docker compose up -d bot</)
    assert.match(plan, /class="web"[^>]*>[\s\S]*?docker compose --profile dashboard up -d dashboard/)
})

const guideFiles = () => {
    const folder = new URL("../content/docs/nightly/features/", import.meta.url)
    return readdirSync(folder).map((name) => [name, readFileSync(new URL(name, folder), "utf8")])
}

test("Every command in the guides says who may use it", () => {
    let count = 0
    for (const [name, text] of guideFiles())
        for (const { command, label } of readCommands(text)) {
            count++
            assert.ok(label, `${name}: Add who may use ${command} to src/docs/who.js`)
        }
    assert.ok(count > 300)
})

test("The longest matching start decides who may use a command", () => {
    for (const [command, who] of [
        ["!ticket open [category]", "everyone"],
        ["!ticket claim [ticket]", "support"],
        ["!ticket category set <name> staff @roles...\\|none", "admins"],
        ["`!roles choose colors`", "everyone"],
        ["!roles post #channel", "admins"],
        ["!<command> help", "everyone"],
        ["!profile on\\|off", "managers"],
        ["!profile [@member]", "everyone"],
        ["!backup preview", "owner"],
    ])
        assert.equal(whoMay(command), who, command)
    assert.equal(whoMay("!unknown thing"), undefined)
})

test("A command table becomes a list with the command, what it does and who may use it", () => {
    const cell = (value) => ({ type: "tableCell", children: [{ type: "text", value }] })
    const table = (rows) => ({
        type: "table",
        children: rows.map((row) => ({ type: "tableRow", children: row.map(cell) })),
    })
    const tree = {
        type: "root",
        children: [
            table([
                ["Command", "Who", "What it does"],
                ["!solved", "Post author, staff", "Closes the post"],
                ["!rank", "", "Shows the level"],
            ]),
            table([
                ["Level", "What happens"],
                ["3", "Normal operation"],
            ]),
        ],
    }
    remarkCommands()(tree)
    const words = (node) => node.value ?? (node.children ?? []).map(words).join("|")
    assert.deepEqual(tree.children[0].children.map(words), [
        "!solved|Closes the post|Post author, staff",
        `!rank|Shows the level|${WHO.everyone}`,
    ])
    assert.equal(tree.children[1].type, "table")
})

test("Examples written as a conversation read as one, and other code stays code", () => {
    const lines = readChat("Sam:   !warn @Alex <b>\nNeonFlux: Case #12\n\nJo reacts\nBot:   (a rank card)")
    assert.deepEqual(
        lines.map(({ who }) => who),
        ["Sam", "NeonFlux", undefined, "Bot"],
    )
    const html = chatHtml(lines)
    assert.match(html, /<code>!warn @Alex &lt;b><\/code>/)
    assert.match(html, /<b>NeonFlux<\/b> <span>a rank card<\/span>/)
    assert.equal(readChat("docker compose up -d\ncurl http://localhost:3210"), undefined)
})

test("A long name is cut only after a separator, keeps short ends together and stays the same text", () => {
    for (const pieces of [
        ["neonflux_", "update_", "general"],
        ["ghcr.io/", "neontechspace/", "neonflux-", "dashboard:latest"],
        ["https://", "dashboard.example.com/", "auth/", "fluxer/", "callback"],
        ["!mod set <moderation|", "cases|", "automod> #staff"],
        ["CONVEX_", "SELF_", "HOSTED_", "ADMIN_KEY"],
        ["org.", "opencontainers.", "image.", "revision"],
        ["123456789012345678"],
        ["--profile dashboard"],
        ["a sentence without any long name"],
    ])
        assert.deepEqual(breakable(pieces.join("")), pieces)
})

test("The command page holds every command, and the search finds one by a few letters", () => {
    const rows = JSON.parse(readFileSync(join(dist, "docs/commands.json"), "utf8"))
    const html = readFileSync(join(dist, "docs/commands/index.html"), "utf8")
    assert.equal((html.match(/<p class="cmd">/g) ?? []).length, rows.length)
    for (const [, , , href] of rows) assert.ok(existsSync(join(dist, href, "index.html")), href)
    assert.match(matchCommands("!ticket cl", rows)[0][0], /^!ticket cl/)
    assert.ok(matchCommands("leaderboard", rows)[0][0].startsWith("!leaderboard"))
    assert.deepEqual(matchCommands("  ", rows), [])
})

test("The sidebar groups the guides by the same five areas as the site, and marks the open page", () => {
    const html = readFileSync(join(dist, "docs/features/tickets/index.html"), "utf8")
    const side = /<aside class="side"[\s\S]*?<\/aside>/.exec(html)?.[0] ?? ""
    assert.deepEqual(
        [...side.matchAll(/<summary>([^<]+)</g)].map((match) => match[1].trim()),
        [...AREAS.map((area) => area.name), "Host it"],
    )
    assert.match(side, /<details[^>]* open[^>]*>\s*<summary>\s*Talk/)
    assert.match(side, /href="\/docs\/features\/tickets\/" aria-current="page"/)
})

test("Every guide has its own object at its head, and no area shows one twice", () => {
    const { sections } = JSON.parse(readFileSync(new URL("../content/docs/nightly/meta.json", import.meta.url), "utf8"))
    for (const { pages } of sections.flatMap(({ groups }) => groups)) {
        const art = pages.map((page) => GUIDE_ART[page])
        assert.ok(
            art.every((file) => file && existsSync(join(dist, "art", file))),
            `A guide has no object: ${pages[art.findIndex((file) => !file)]}`,
        )
        assert.equal(new Set(art).size, art.length, `${pages[0]} and its neighbors share an object`)
    }
})

test("Dashboard and chat steps under one heading become one choice, and a single way stays as it is", () => {
    const heading = (depth, value) => ({ type: "heading", depth, children: [{ type: "text", value }] })
    const step = (value) => ({ type: "paragraph", children: [{ type: "text", value }] })
    const tree = {
        type: "root",
        children: [
            heading(2, "Set it up"),
            step("before"),
            heading(3, "On the dashboard"),
            step("click"),
            heading(3, "In chat"),
            step("send"),
            heading(2, "Later"),
            heading(3, "In chat"),
            step("only way"),
        ],
    }
    remarkWays()(tree)
    const flat = tree.children.map((node) => node.value ?? node.children[0].value).join("")
    assert.match(flat, /value="dashboard" checked.*value="chat" \/>/)
    assert.match(flat, /data-way="dashboard">click<\/div><div class="way-to" data-way="chat">send<\/div><\/div>Later/)
    assert.equal(tree.children.filter((node) => node.type === "heading").length, 3)
})
