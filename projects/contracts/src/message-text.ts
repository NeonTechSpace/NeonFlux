import { stripInvisible } from "./security-guards.ts"

// How the filters read a message: Its words, its links and the websites behind them

// Letters, digits, marks and _ make up a word, as \w does in scripts written with spaces
const wordCharacter = /^[\p{L}\p{N}\p{M}_]$/u
// Scripts written without spaces between words, where a word's edge cannot be seen in the text
const unspaced =
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u
/** Whether a character continues a word across an edge. The text's end, punctuation and characters of unspaced scripts never do */
const joins = (character: string) => character !== "" && wordCharacter.test(character) && !unspaced.test(character)
/** Text as words patterns compare it: Invisible characters stripped, compatibility forms such as fullwidth letters folded, and lowercase */
export const foldWords = (text: string) => stripInvisible(text).normalize("NFKC").toLowerCase()
const before = (text: string, at: number) => {
    const code = text.charCodeAt(at - 1)
    return at >= 2 && code >= 0xdc00 && code <= 0xdfff ? text.slice(at - 2, at) : text.slice(at - 1, at)
}
const after = (text: string, at: number) => (at < text.length ? String.fromCodePoint(text.codePointAt(at)!) : "")
/**
 * Whether folded text holds a words pattern as literal text. Each edge of the pattern that ends in a word character must meet a
 * character that does not continue the word, or the end of the text. A * at the start or end of the pattern lifts that edge's
 * boundary, and a * anywhere else is literal
 */
export function wordMatches(folded: string, pattern: string) {
    const value = foldWords(pattern)
    const open = { left: value.startsWith("*"), right: value.length > 1 && value.endsWith("*") }
    const core = value.slice(open.left ? 1 : 0, open.right ? -1 : undefined)
    if (core === "") return false
    const first = after(core, 0),
        last = before(core, core.length)
    for (let at = folded.indexOf(core); at !== -1; at = folded.indexOf(core, at + 1)) {
        const end = at + core.length
        if (
            (open.left || !joins(first) || !joins(before(folded, at))) &&
            (open.right || !joins(last) || !joins(after(folded, end)))
        )
            return true
    }
    return false
}
// Markup and quotes that can stand right behind an address without a space, such as **https://example.com** or ||https://example.com||.
// None of them can be part of a host that resolves
const behindHost = /[*~|"'`()[\]{}!$&+,;=^\u201c\u201d\u201e\u2018\u2019\u00ab\u00bb]/
const parsed = (raw: string) => {
    try {
        return new URL(/^www\./i.test(raw) ? `https://${raw}` : raw)
    } catch {
        // Malformed local text is not a URL
        return undefined
    }
}
/**
 * The links in a message, parsed the way a browser reads them. A host ends at Markdown marks and quotes, and an _ behind its ending is one too.
 * What stands before an @ can hold such a mark, so there both readings count: The address up to the mark and the whole one
 */
export function links(content: string): URL[] {
    const result: URL[] = []
    for (const [match] of content.matchAll(/(?<![a-z0-9])(?:https?:\/\/|www\.)[^\s<>]+/gi)) {
        const raw = match.replace(/[),.!?;]+$/, ""),
            start = /^www\./i.test(raw) ? 0 : raw.indexOf("//") + 2,
            authority = /^[^/?#\\]*/.exec(raw.slice(start))![0],
            at = authority.lastIndexOf("@") + 1
        const until = (from: number) => {
            const mark = authority.slice(from).search(behindHost),
                host = (mark === -1 ? authority : authority.slice(0, from + mark)).replace(/_[^.@]*$/, "")
            // An address in brackets, such as [::1], starts with what elsewhere ends one
            return authority[from] === "[" || host.length === authority.length
                ? raw
                : raw.slice(0, start) + host.replace(/[.:]+$/, "")
        }
        const whole = parsed(until(at)),
            marked = at > 0 && behindHost.test(authority.slice(0, at)) ? parsed(until(0)) : undefined
        if (whole) result.push(whole)
        if (marked && marked.hostname !== whole?.hostname) result.push(marked)
    }
    return result
}
/** The lowercase host of a link */
export const hostname = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, "")
export function domains(content: string): string[] {
    return links(content).map(hostname)
}
export function domainMatches(hosts: string[], patterns: string[]) {
    return hosts.some((host) => patterns.some((p) => host === p || host.endsWith(`.${p}`)))
}
