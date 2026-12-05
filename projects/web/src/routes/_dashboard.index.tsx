import { createFileRoute, redirect } from "@tanstack/react-router"
import { dashboardSearch, parseAuthError, type AuthError, type DashboardLocation } from "../dashboard"
import { dashboardRouteTarget } from "./_dashboard"

// Legacy query-parameter dashboard links redirect to the clean path routes while keeping sign-in error notices
export const Route = createFileRoute("/_dashboard/")({
    validateSearch: (search: Record<string, unknown>): DashboardLocation & { authError?: AuthError | undefined } => ({
        ...dashboardSearch(search),
        ...(search.section === "overview" ? { section: "overview" as const } : {}),
        authError: parseAuthError(search.authError),
    }),
    beforeLoad: ({ search }) => {
        if (search.server || search.section)
            throw redirect({ ...dashboardRouteTarget(search, search.authError), replace: true })
    },
    component: () => null,
})
