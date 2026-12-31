// An example written as "Sam: !warn @Alex" lines reads as a chat, with the same faces as the homepage's examples.
// Words in brackets and lines without a name are what happens rather than what is said

import { breakable } from "./breaks.mjs"

const spoken = /^([A-Z][\w-]*(?: [a-z][\w ]*?)?(?: \([^)]+\))?|#[\w-]+):\s+(.*)$/
const hues = [200, 280, 220, 300, 160, 265, 330, 40]
const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
const wrapping = (text) => breakable(text).map(escape).join("<wbr>")
const code = (text) =>
    text
        .split(/`([^`]+)`/)
        .map((part, index) => (index % 2 ? `<code>${wrapping(part)}</code>` : wrapping(part)))
        .join("")

/** Splits an example into who said what, or nothing when it is not a conversation */
export function readChat(value) {
    const lines = []
    for (const raw of value.split("\n")) {
        if (!raw.trim()) continue
        const match = spoken.exec(raw)
        if (match) lines.push({ who: match[1], text: match[2].trim() })
        else if (/^\s/.test(raw) && lines.length) lines.at(-1).text += `\n${raw.trim()}`
        else lines.push({ text: raw.trim() })
    }
    const said = lines.filter((line) => line.who).length
    return said >= 1 && said >= lines.length / 3 ? lines : undefined
}

export function chatHtml(lines) {
    const seen = new Map()
    const rows = lines.map(({ who, text }) => {
        const act = !who || /^\(.*\)$/.test(text)
        const words = text
            .replace(/^\((.*)\)$/, "$1")
            .split("\n")
            .map(code)
            .join("<br>")
        if (!who) return `<div class="chat-line act"><p>${words}</p></div>`
        const name = who.replace(/ \(.*/, ""),
            bot = /^(NeonFlux|Bot)$/.test(name),
            place = name.startsWith("#")
        if (!seen.has(name)) seen.set(name, hues[seen.size % hues.length])
        const face = bot
            ? '<i class="av bot" aria-hidden="true"><img src="/art/neonflux-bot.webp" alt="" width="160" height="176" style="max-width:min(100%,106px);max-height:117px" loading="lazy" decoding="async"></i>'
            : `<i class="av" style="--h:${seen.get(name)}" aria-hidden="true">${place ? "#" : escape(name[0])}</i>`
        const typed = !act && text.startsWith("!")
        return `<div class="chat-line${act ? " act" : ""}">${face}<p><b>${escape(who.replace(/^Bot$/, "NeonFlux"))}</b> ${typed ? `<code>${words}</code>` : `<span>${words}</span>`}</p></div>`
    })
    return `<div class="chat" role="group" aria-label="Example conversation">${rows.join("")}</div>`
}

export default function remarkChat() {
    const visit = (parent) => {
        if (!Array.isArray(parent.children)) return
        parent.children = parent.children.map((child) => {
            if (child.type === "code" && (!child.lang || child.lang === "text")) {
                const lines = readChat(child.value)
                if (lines) return { type: "html", value: chatHtml(lines) }
            }
            visit(child)
            return child
        })
    }
    return (tree) => visit(tree)
}
