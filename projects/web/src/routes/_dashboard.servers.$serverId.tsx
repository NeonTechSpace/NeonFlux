import { createFileRoute, notFound, Outlet, rootRouteId } from "@tanstack/react-router"
import { isServerId } from "../dashboard"

export const Route = createFileRoute("/_dashboard/servers/$serverId")({
    beforeLoad: ({ params }) => {
        if (!isServerId(params.serverId)) throw notFound({ routeId: rootRouteId })
    },
    component: () => <Outlet />,
})
