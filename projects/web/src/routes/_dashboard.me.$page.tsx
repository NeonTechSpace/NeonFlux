import { createFileRoute, notFound, rootRouteId } from "@tanstack/react-router"
import { ownFeature } from "@neonflux/contracts/own-pages"
import { parseAuthError, type AuthError } from "../dashboard"

// The pages of the person who is signed in, such as their roles and their profile
export const Route = createFileRoute("/_dashboard/me/$page")({
    validateSearch: (search: Record<string, unknown>): { authError?: AuthError | undefined } => ({
        authError: parseAuthError(search.authError),
    }),
    beforeLoad: ({ params }) => {
        if (!ownFeature(params.page)) throw notFound({ routeId: rootRouteId })
    },
    component: () => null,
})
