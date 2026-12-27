import { createFileRoute, notFound, redirect, rootRouteId } from "@tanstack/react-router"
import { isAreaId, isSectionId, parseAuthError, type AuthError } from "../dashboard"

export const Route = createFileRoute("/_dashboard/servers/$serverId/$section")({
    validateSearch: (search: Record<string, unknown>): { authError?: AuthError | undefined } => ({
        authError: parseAuthError(search.authError),
    }),
    beforeLoad: ({ params, search }) => {
        if (params.section === "overview" || params.section === "me")
            throw redirect({
                to: "/servers/$serverId",
                params: { serverId: params.serverId },
                search: { authError: search.authError },
                replace: true,
            })
        if (!isSectionId(params.section) && !isAreaId(params.section)) throw notFound({ routeId: rootRouteId })
    },
    component: () => null,
})
