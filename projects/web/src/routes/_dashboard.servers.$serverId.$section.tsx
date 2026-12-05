import { createFileRoute, notFound, redirect, rootRouteId } from "@tanstack/react-router"
import { isSectionId } from "../dashboard"

export const Route = createFileRoute("/_dashboard/servers/$serverId/$section")({
    beforeLoad: ({ params }) => {
        if (params.section === "overview")
            throw redirect({ to: "/servers/$serverId", params: { serverId: params.serverId }, replace: true })
        if (!isSectionId(params.section)) throw notFound({ routeId: rootRouteId })
    },
    component: () => null,
})
