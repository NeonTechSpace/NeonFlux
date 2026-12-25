// Named overrides describe the uneven boundaries between the dashboard, bot, and public guides.
// Everything else comes from live navigation, section imports, MCP guides and the repository table.
import { readFileSync, readdirSync, existsSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { navigation, searchSections } from "../web/src/dashboard-location.ts"
import { describeMcpFamily } from "../web/src/server/mcp-guide.ts"

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const read = (p) => readFileSync(resolve(workspace, p), "utf8")
const table = read("../docs/REPOSITORY.md").split("| Feature | Bot")[1].split("\n").slice(2)
const bindings = new Map()
for (const line of table) {
    if (!line.startsWith("|")) break
    const parts = line.split("|")
    const prefixes = parts.slice(2, 5).map((cell) => Array.from(cell.matchAll(/`([^`]+)`/g), (m) => m[1]))
    for (const key of prefixes.flat()) bindings.set(key.toLowerCase(), prefixes)
}
const modules = new Map(
    Array.from(read("web/src/dashboard-sections.tsx").matchAll(/^    (\w+): \(\) => import\("\.\/(.+?)"\)/gm), (m) => [
        m[1],
        m[2],
    ]).reverse(),
)
const aliases = {
    freegames: "feed",
    general: "generalSettings",
    custom: "responses",
    auto: "responses",
    commandrules: "commandRules",
    verification: "roles",
    private: "privateData",
    logs: "metadataLogs",
    autorole: "roles",
    reaction: "roles",
    temproles: "temporaryRoles",
    messages: "publishing",
    audit: "auditLog",
    mcp: "dashboard",
    export: "serverExport",
}
const guides = {
    freegames: "free-games",
    general: "first-steps",
    presets: "first-steps",
    structure: "structure-editor",
    sidebar: "first-steps",
    custom: "custom-responses",
    auto: "custom-responses",
    commandrules: "command-rules",
    antinuke: "anti-nuke",
    alerts: "security-alerts",
    private: "moderation",
    rights: "staff-rights",
    autorole: "roles",
    reaction: "roles",
    rolepicker: "roles",
    temproles: "roles",
    onboarding: "welcome",
    memberlist: "roles",
    publishing: "messages",
    schedules: "messages",
    sticky: "sticky-messages",
    greetings: "welcome",
    youtube: "stream-alerts",
    twitch: "stream-alerts",
    profile: "profiles",
    milestones: "birthdays",
    showcase: "profiles",
    lfg: "looking-for-group",
    links: "link-previews",
    helpdesk: "help-desk",
    audit: "first-steps",
    recovery: "first-steps",
    templates: "backup",
    export: "backup",
}
export function lookup(id) {
    const group = bindings.get((aliases[id] ?? id).toLowerCase())
    if (!group) throw Error("Missing feature mapping for " + id)
    const [bot, backend, contracts] = group
    const view = modules.get(id) ?? (["reaction", "autorole", "verification"].includes(id) ? "role-settings" : id)
    const family =
        {
            freegames: "feeds",
            custom: "responses",
            auto: "responses",
            reaction: "roles",
            autorole: "roles",
            verification: "roles",
        }[id] ?? id
    const guide = describeMcpFamily(family)
    const matches = (dir, names) =>
        readdirSync(resolve(workspace, dir))
            .filter((p) => names.some((n) => p === n + ".ts" || p === n + ".test.ts" || p.startsWith(n + "-")))
            .map((p) => dir + "/" + p)
    const files = [
        ...matches("bot/src", id === "mcp" ? ["dashboard-mcp"] : bot),
        ...matches("backend/convex", id === "mcp" ? ["dashboardMcp"] : backend),
        ...matches("contracts/src", id === "mcp" ? ["mcp"] : contracts),
        "web/src/" + view + ".tsx",
        "site/content/docs/nightly/features/" + (guides[id] ?? id) + ".md",
    ]
    for (const file of files)
        if (!existsSync(resolve(workspace, file))) throw Error("Missing feature entry point " + file)
    const tests = ["bot", "backend", "web"].flatMap((pkg) =>
        matches(pkg + "/tests", [
            id,
            view,
            family,
            ...(id === "mcp" ? ["dashboard-mcp"] : [...contracts, ...bot, ...backend]),
        ]).filter((p) => p.endsWith(".test.ts")),
    )
    if (
        [
            "greetings",
            "onboarding",
            "publishing",
            "schedules",
            "events",
            "tickets",
            "moderation",
            "cleanup",
            "auto",
            "custom",
        ].includes(id)
    )
        tests.push("web/tests/configuration-leaves.test.ts", "web/tests/configuration-shared.test.ts")
    return { id, files, tests, tool: guide?.tool }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const query = process.argv.slice(2).join(" ")
    const id = searchSections(query)[0]
    if (!id || id === "overview") {
        console.log(navigation.flatMap(([, items]) => items.map(([id]) => id)).join(", "))
        if (query) process.exitCode = 1
    } else {
        const result = lookup(id)
        console.log([result.id, result.tool, ...result.files, ...result.tests].filter(Boolean).join("\n"))
    }
}
