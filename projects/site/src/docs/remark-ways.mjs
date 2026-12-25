// "On the dashboard" and "In chat" one after the other are two ways to the same result, so the page shows one at a time and the
// reader picks. The Markdown keeps both as plain headings. The choice is made of radio buttons, so it works without a script
const WAYS = { "On the dashboard": "dashboard", "In chat": "chat" }
const textOf = (node) => node.value ?? (node.children ?? []).map(textOf).join("")
const html = (value) => ({ type: "html", value })

export default function remarkWays() {
    return (tree) => {
        const { children } = tree
        let count = 0
        for (let i = 0; i < children.length; i++) {
            const start = children[i]
            if (start.type !== "heading" || !WAYS[textOf(start)]) continue
            // Each way reaches to the next heading of any kind
            const parts = []
            let at = i
            while (
                children[at]?.type === "heading" &&
                children[at].depth === start.depth &&
                WAYS[textOf(children[at])]
            ) {
                const name = textOf(children[at])
                let end = at + 1
                while (end < children.length && children[end].type !== "heading") end++
                parts.push({ name, body: children.slice(at + 1, end) })
                at = end
            }
            if (parts.length < 2) continue
            const group = `way-${++count}`
            const choices = parts
                .map(
                    ({ name }, n) =>
                        `<label><input type="radio" name="${group}" value="${WAYS[name]}"${n ? "" : " checked"} /><span>${name}</span></label>`,
                )
                .join("")
            const shown = [
                html(
                    `<div class="ways-to"><fieldset class="who-am-i"><legend class="sr-only">Where to do it</legend>${choices}</fieldset>`,
                ),
                ...parts.flatMap(({ name, body }) => [
                    html(`<div class="way-to" data-way="${WAYS[name]}">`),
                    ...body,
                    html("</div>"),
                ]),
                html("</div>"),
            ]
            children.splice(i, at - i, ...shown)
            i += shown.length - 1
        }
    }
}
