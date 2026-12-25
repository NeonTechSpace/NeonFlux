import type { APIRoute } from "astro"
import { getCollection } from "astro:content"
import { allCommands } from "../../docs/commands.js"
import { defaultDocsData } from "../../llms.js"

// The search dialog loads this when it opens, so a command is found by its own name and not only by its page
export const GET: APIRoute = async () => {
    const { target, nav, bySlug } = defaultDocsData(
        await getCollection("docs"),
        import.meta.glob("../../../content/docs/*/meta.json", { eager: true }),
    )
    const rows = allCommands(nav, bySlug, target).flatMap((guide) =>
        guide.commands.map((item) => [item.command, item.does, item.label, guide.href, guide.title, guide.area ?? ""]),
    )
    return new Response(JSON.stringify(rows), { headers: { "Content-Type": "application/json" } })
}
