import { createFileRoute, redirect } from "@tanstack/react-router"
import { dashboardSearch } from "../dashboard"
import { dashboardRouteTarget } from "./_dashboard"

const AUTH_ERRORS = new Set(["state", "denied", "configuration", "unavailable"])

// Legacy query-parameter dashboard links redirect to the clean path routes while keeping sign-in error notices
export const Route = createFileRoute("/_dashboard/")({
    validateSearch: (search: Record<string, unknown>) => ({
        ...dashboardSearch(search),
        ...(typeof search.authError === "string" && AUTH_ERRORS.has(search.authError)
            ? { authError: search.authError }
            : {}),
    }),
    beforeLoad: ({ search }) => {
        if (search.server || search.section) throw redirect({ ...dashboardRouteTarget(search), replace: true })
    },
    component: () => null,
})
