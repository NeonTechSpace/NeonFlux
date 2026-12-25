// Every command of a docs version in one list, read from the guides' own tables. The command page and the search use it
import { AREAS, areaOfGuide } from "../areas.js"
import { pageHref } from "./versions.js"
import { WHO, whoMay, whoSaid } from "./who.js"

const cells = (line) =>
    line
        .trim()
        .replace(/^\||\|$/g, "")
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replaceAll("\\|", "|"))
const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "")

/** Reads the command tables of one guide as { command, does, who } */
export function readCommands(markdown) {
    const found = []
    const lines = markdown.split("\n")
    for (let i = 0; i < lines.length; i++) {
        if (!/^\|\s*Commands?\s*\|/i.test(lines[i])) continue
        const whoAt = cells(lines[i]).findIndex((name) => name.toLowerCase() === "who")
        for (i += 2; lines[i]?.startsWith("|"); i++) {
            const row = cells(lines[i])
            const own = whoAt < 0 ? "" : row[whoAt]
            const who = own ? whoSaid(own) : whoMay(row[0])
            found.push({
                command: plain(row[0]),
                does: plain(row.filter((_, at) => at > 0 && at !== whoAt).join(". ")),
                who: who ?? "other",
                label: who ? WHO[who] : own,
            })
        }
    }
    return found
}

/** All commands of a version, guide by guide in the sidebar's order. `entries` are that version's pages by slug */
export function allCommands(nav, bySlug, target) {
    const order = nav.flatMap((section) => section.groups.flatMap((group) => group.pages))
    return order.flatMap(({ slug, title }) => {
        const commands = readCommands(bySlug.get(slug)?.body ?? "")
        return commands.length
            ? [{ slug, title, href: pageHref(target, slug), area: areaOfGuide(slug.split("/").at(-1))?.id, commands }]
            : []
    })
}

/** The same list by area, in the order of the sidebar. What belongs to none of them comes first */
export function commandAreas(commands) {
    return [{ id: "start", name: "First steps" }, ...AREAS]
        .map((area) => ({
            ...area,
            anchor: `area-${area.id}`,
            guides: commands.filter((guide) => (guide.area ?? "start") === area.id),
        }))
        .filter((area) => area.guides.length)
}
