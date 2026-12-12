import { createFileRoute } from "@tanstack/react-router"
import { readiness } from "../server/readiness"
export const Route = createFileRoute("/api/readyz")({
    server: { handlers: { GET: () => readiness() } },
})
