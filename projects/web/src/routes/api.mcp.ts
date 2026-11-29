import { createFileRoute } from "@tanstack/react-router"
import { mcpRoute } from "../server/mcp"

export const Route = createFileRoute("/api/mcp")({
    server: {
        handlers: {
            POST: ({ request }) => mcpRoute(request),
            GET: ({ request }) => mcpRoute(request),
            DELETE: ({ request }) => mcpRoute(request),
        },
    },
})
