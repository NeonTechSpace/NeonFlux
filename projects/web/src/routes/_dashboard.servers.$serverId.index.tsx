import { createFileRoute } from "@tanstack/react-router"
import { parseAuthError, type AuthError } from "../dashboard"

export const Route = createFileRoute("/_dashboard/servers/$serverId/")({
    validateSearch: (search: Record<string, unknown>): { authError?: AuthError | undefined } => ({
        authError: parseAuthError(search.authError),
    }),
    component: () => null,
})
