import { createFileRoute, notFound, redirect, rootRouteId } from "@tanstack/react-router"
import { isAreaId, isSectionId, parseAuthError, type AuthError } from "../dashboard"

// Single-server mode places the section directly in the path, while unknown top-level paths return 404
export const Route = createFileRoute("/_dashboard/$section")({
    validateSearch: (search: Record<string, unknown>): { authError?: AuthError | undefined } => ({
        authError: parseAuthError(search.authError),
    }),
    beforeLoad: ({ params, search }) => {
        if (params.section === "overview" || params.section === "servers" || params.section === "me")
            throw redirect({ to: "/", search: { authError: search.authError }, replace: true })
        if (!isSectionId(params.section) && !isAreaId(params.section)) throw notFound({ routeId: rootRouteId })
    },
    component: () => null,
})
