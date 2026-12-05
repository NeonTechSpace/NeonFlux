import { createFileRoute, notFound, redirect, rootRouteId } from "@tanstack/react-router"
import { isSectionId } from "../dashboard"

// Single-server mode places the section directly in the path, while unknown top-level paths return 404
export const Route = createFileRoute("/_dashboard/$section")({
    beforeLoad: ({ params }) => {
        if (params.section === "overview" || params.section === "servers") throw redirect({ to: "/", replace: true })
        if (!isSectionId(params.section)) throw notFound({ routeId: rootRouteId })
    },
    component: () => null,
})
