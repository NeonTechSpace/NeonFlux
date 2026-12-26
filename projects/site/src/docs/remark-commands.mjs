// A command table becomes a list made for scanning: The command, what it does and who may use it. The Markdown stays a
// plain table with the columns Command and What it does, and a Who column where a page needs its own words
import { WHO, whoMay, whoSaid } from "./who.js"

/** A list this long gets a field that narrows it */
export const findableCommands = 10

const textOf = (node) => node.value ?? (node.children ?? []).map(textOf).join("")
const element = (hName, className, children, extra = {}) => ({
    type: "command",
    data: { hName, hProperties: { className, ...extra } },
    children,
})

export const isCommandTable = (node) =>
    node.type === "table" &&
    node.children.length > 1 &&
    /^commands?$/i.test(textOf(node.children[0].children[0]).trim())

/** The rows of a command table as { command, does, who, label }, with the cells' Markdown nodes */
export function commandRows(table) {
    const [head, ...rows] = table.children
    const names = head.children.map((cell) => textOf(cell).trim().toLowerCase())
    const whoAt = names.findIndex((name) => name === "who")
    return rows.map((row) => {
        const own = whoAt < 0 ? "" : textOf(row.children[whoAt] ?? {}).trim()
        const who = own ? whoSaid(own) : whoMay(textOf(row.children[0]).trim())
        return {
            command: row.children[0],
            does: row.children.filter((_, i) => i > 0 && i !== whoAt),
            who,
            label: who ? WHO[who] : own,
        }
    })
}

const list = (rows) =>
    element(
        "ul",
        ["cmds"],
        rows.map(({ command, does, who, label }) =>
            element(
                "li",
                [],
                [
                    element("p", ["cmd"], command.children),
                    ...does.map((cell) => element("p", ["does"], cell.children)),
                    ...(label
                        ? [element("p", ["who"], [{ type: "text", value: label }], { "data-who": who ?? "other" })]
                        : []),
                ],
                { "data-long": textOf(command).length > 34 ? "" : undefined },
            ),
        ),
    )

const finder = {
    type: "html",
    value: '<label class="cmd-find" data-pagefind-ignore><span class="sr-only">Find a command on this page</span><input type="search" placeholder="Find a command" autocomplete="off" /></label><p class="none" role="status" data-none></p>',
}

export default function remarkCommands() {
    return (tree) => {
        const total = tree.children.filter(isCommandTable).reduce((sum, table) => sum + table.children.length - 1, 0)
        let placed = total < findableCommands
        const visit = (parent) => {
            if (!Array.isArray(parent.children)) return
            parent.children = parent.children.flatMap((child) => {
                if (!isCommandTable(child)) {
                    visit(child)
                    return [child]
                }
                const shown = list(commandRows(child))
                if (placed) return [shown]
                placed = true
                return [finder, shown]
            })
        }
        visit(tree)
    }
}
