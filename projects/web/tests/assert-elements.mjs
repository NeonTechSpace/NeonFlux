// Loaded before every web test. A failed comparison prints both values to any depth, and an element that React rendered leads to React's whole
// tree, so one failing test took all memory of the computer instead of a line of output. Elements are compared and printed by a short name
import assert from "node:assert/strict"

const isElement = (value) =>
    typeof value === "object" &&
    value !== null &&
    typeof value.nodeType === "number" &&
    typeof value.nodeName === "string"

/** The value with each element replaced by its name, the same one for the same element within a comparison */
function named(value, names) {
    if (Array.isArray(value)) return value.map((entry) => named(entry, names))
    if (!isElement(value)) return value
    let name = names.get(value)
    if (!name) {
        const text = (value.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
        names.set(value, (name = `<${value.nodeName.toLowerCase()}> #${names.size + 1} ${text}`.trim()))
    }
    return name
}

for (const method of [
    "equal",
    "strictEqual",
    "notEqual",
    "notStrictEqual",
    "deepEqual",
    "deepStrictEqual",
    "notDeepEqual",
]) {
    const compare = assert[method]
    assert[method] = (actual, expected, ...rest) => {
        const names = new Map()
        return compare(named(actual, names), named(expected, names), ...rest)
    }
}
