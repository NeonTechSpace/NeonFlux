// Where a long name may wrap. Without this a browser either splits it in the middle of a word or lets it run out of its box

// A name breaks after one of these and before a letter, a digit or an opening bracket. A dot is none, since it belongs inside a domain or a number
const PART = /[^_/|=,&?#-]*[_/|=,&?#-]+|[^_/|=,&?#-]+/g
/** Shorter pieces stay with their neighbor, so no line starts or ends with a stray letter or two */
const SHORTEST = 4

/** A piece longer than this may wrap after a dot as well, such as the label org.opencontainers.image.revision */
const LONG = 24

/** The pieces of one word that may stand on lines of their own */
function pieces(word) {
    const found = [],
        parts = (word.match(PART) ?? [word]).flatMap((part) =>
            part.length > LONG ? part.match(/[^.]*\.+|[^.]+/g) : [part],
        )
    for (const part of parts) {
        const last = found.at(-1)
        if (last !== undefined && (last.length < SHORTEST || !/^[\p{L}\p{N}<[({]/u.test(part)))
            found[found.length - 1] += part
        else found.push(part)
    }
    if (found.length > 1 && found.at(-1).length < SHORTEST) found.splice(-2, 2, found.at(-2) + found.at(-1))
    return found
}
/** A text cut at every place it may wrap besides its spaces. Joined together the pieces are the text again */
export function breakable(text) {
    const cut = [""]
    for (const word of text.split(/(\s+)/)) {
        const [first, ...rest] = /\s/.test(word) || word.length < 12 ? [word] : pieces(word)
        cut[cut.length - 1] += first
        cut.push(...rest)
    }
    return cut
}

/** An address or a path in a text, such as twitter.com/someone/status/123 */
const LINK = /[^\s/]\/[^\s/]\S{8,}/
/** A name this short never wraps where it opens a row of a table, unless the screen is a small one */
const WHOLE = 26
const isCell = (node) => node.type === "element" && node.tagName === "td"
/** Lets the names in code and the addresses in a text wrap only where they may. Blocks of code have wrapping of their own */
export default function rehypeBreaks() {
    const visit = (parent, inCode, opensRow) => {
        if (!Array.isArray(parent?.children)) return
        parent.children = parent.children.flatMap((child, index) => {
            if (child.type === "text" && (inCode || LINK.test(child.value))) {
                const cut = breakable(child.value)
                return cut.length < 2
                    ? [child]
                    : cut.flatMap((value, index) => [
                          ...(index ? [{ type: "element", tagName: "wbr", properties: {}, children: [] }] : []),
                          { type: "text", value },
                      ])
            }
            if (child.type !== "element" || child.tagName === "pre") return [child]
            const code = child.tagName === "code",
                [only] = child.children
            if (code && opensRow && child.children.length === 1 && only.type === "text" && only.value.length <= WHOLE)
                child.properties = { ...child.properties, className: ["whole"] }
            visit(child, inCode || code, opensRow || (isCell(child) && !parent.children.slice(0, index).some(isCell)))
            return [child]
        })
    }
    return (tree) => visit(tree, false, false)
}
