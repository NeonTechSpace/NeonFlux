// Three claims a visitor can check on the homepage, each with the real lines that make it true. The build reads them from
// the bot and the backend, so they can never drift from the code. A moved excerpt stops the build and names its claim
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { repoUrl } from "./features.js"

const claims = [
    {
        claim: "The giveaway draw is fair",
        why: "The shuffle uses the same random source as encryption keys",
        file: "bot/src/giveaway-worker.ts",
        from: "export function drawOrder(",
        to: "\n}",
    },
    {
        claim: "Statistics never name a member",
        why: "A day stores joins, leaves and finished checklists, and no names",
        file: "backend/convex/schema.ts",
        from: "analyticsDays: defineTable({",
        to: "\n    })",
    },
    {
        claim: "Moderation cannot touch the owner",
        why: "The sender, the bot, the owner and every Administrator are off limits",
        file: "bot/src/safety-permissions.ts",
        from: "const targetProtected =",
        to: '"Administrator"))',
    },
]

/** Cuts the lines from `from` through the first `to` after it and removes their shared indent */
export function cut(source, from, to) {
    const start = source.indexOf(from),
        end = start < 0 ? -1 : source.indexOf(to, start)
    if (end < 0) return undefined
    const lineStart = source.lastIndexOf("\n", start) + 1,
        lines = source.slice(lineStart, end + to.length).split("\n"),
        indent = /^ */.exec(lines[0])[0].length
    return {
        code: lines.map((line) => line.slice(Math.min(indent, /^ */.exec(line)[0].length))).join("\n"),
        first: source.slice(0, start).split("\n").length,
        count: lines.length,
    }
}

export const readClaims = () =>
    claims.map(({ claim, why, file, from, to }) => {
        const found = cut(readFileSync(resolve(process.cwd(), "..", file), "utf8"), from, to)
        if (!found) throw new Error(`The homepage claim "${claim}" lost its lines in ${file}. Update src/excerpts.js`)
        return {
            claim,
            why,
            file: `projects/${file}`,
            code: found.code,
            href: `${repoUrl}/blob/main/projects/${file}`,
        }
    })
