// Wraps rendered Markdown tables in a named region container and marks purely numeric columns
// so short counts align cleanly with tabular numerals without changing remarkEntries behavior.

const NUMERIC_CELL = /^[~<>+-]?\d+(?:[.,]\d+)?%?$/
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])

const textOf = (node) => {
    if (!node) return ""
    if (node.type === "text") return node.value ?? ""
    if (Array.isArray(node.children)) return node.children.map(textOf).join("")
    return ""
}

const findChild = (node, tag) =>
    Array.isArray(node?.children)
        ? node.children.find((child) => child.type === "element" && child.tagName === tag)
        : null

const rowsOf = (section) =>
    Array.isArray(section?.children)
        ? section.children.filter((child) => child.type === "element" && child.tagName === "tr")
        : []

const cellsOf = (row) =>
    Array.isArray(row?.children)
        ? row.children.filter((child) => child.type === "element" && (child.tagName === "th" || child.tagName === "td"))
        : []

const addClass = (node, name) => {
    node.properties ??= {}
    const current = node.properties.className
    if (Array.isArray(current)) {
        if (!current.includes(name)) current.push(name)
    } else if (typeof current === "string" && current.trim()) {
        if (!current.split(/\s+/).includes(name)) node.properties.className = [current, name]
    } else {
        node.properties.className = [name]
    }
}

const annotateNumericColumns = (table) => {
    const thead = findChild(table, "thead")
    const tbody = findChild(table, "tbody")
    if (!tbody) return
    const bodyRows = rowsOf(tbody)
    if (bodyRows.length === 0) return
    const bodyCells = bodyRows.map(cellsOf)
    const columnCount = Math.max(...bodyCells.map((cells) => cells.length), 0)
    if (columnCount < 2) return
    const headRows = thead ? rowsOf(thead) : []
    for (let col = 0; col < columnCount; col++) {
        let nonEmpty = 0
        let numeric = true
        for (const row of bodyCells) {
            const cell = row[col]
            if (!cell) continue
            const raw = textOf(cell).trim()
            if (!raw) continue
            nonEmpty++
            if (!NUMERIC_CELL.test(raw)) {
                numeric = false
                break
            }
        }
        if (!numeric || nonEmpty === 0) continue
        for (const row of headRows) {
            const cell = cellsOf(row)[col]
            if (cell) addClass(cell, "num")
        }
        for (const row of bodyCells) {
            const cell = row[col]
            if (cell) addClass(cell, "num")
        }
    }
}

export default function rehypeTables() {
    let lastHeading = "",
        named = new Set()
    // Two tables under one heading, or under two headings with the same words, would sound alike in a list of regions
    const nameFor = (table) => {
        const start = lastHeading ? `${lastHeading} table` : "Data table",
            [first] = cellsOf(rowsOf(findChild(table, "thead"))[0]),
            column = textOf(first).trim()
        const own = named.has(start) && column ? `${start}, by ${column}` : start
        let name = own
        for (let number = 2; named.has(name); number++) name = `${own} ${number}`
        named.add(name)
        return name
    }
    const visit = (parent) => {
        if (!Array.isArray(parent?.children)) return
        parent.children = parent.children.map((child) => {
            if (child.type === "element" && HEADING_TAGS.has(child.tagName)) {
                lastHeading = textOf(child).trim()
                return child
            }
            if (child.type === "element" && child.tagName === "table") {
                annotateNumericColumns(child)
                return {
                    type: "element",
                    tagName: "div",
                    properties: { className: ["table-wrap"], role: "region", ariaLabel: nameFor(child) },
                    children: [child],
                }
            }
            visit(child)
            return child
        })
    }
    return (tree) => {
        lastHeading = ""
        named = new Set()
        visit(tree)
    }
}
