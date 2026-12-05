import { createFileRoute } from "@tanstack/react-router"

export const Route = createFileRoute("/_dashboard/servers/$serverId/")({
    component: () => null,
})
