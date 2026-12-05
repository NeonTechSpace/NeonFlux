import { createFileRoute, Outlet, useNavigate, useParams, useSearch } from "@tanstack/react-router"
import { useCallback, useMemo } from "react"
import {
    Dashboard,
    isSectionId,
    isServerId,
    parseAuthError,
    type AuthError,
    type DashboardLocation,
    type NavigateOptions,
} from "../dashboard"

export function dashboardRouteTarget(location: DashboardLocation, authError?: AuthError) {
    const server = isServerId(location.server) ? location.server : undefined
    const section = isSectionId(location.section) && location.section !== "overview" ? location.section : undefined
    const search = { authError }
    if (server && section)
        return { to: "/servers/$serverId/$section" as const, params: { serverId: server, section }, search }
    if (server) return { to: "/servers/$serverId" as const, params: { serverId: server }, search }
    if (section) return { to: "/$section" as const, params: { section }, search }
    return { to: "/" as const, search }
}

// One pathless layout keeps the dashboard session and live client mounted while the path switches servers or sections
export const Route = createFileRoute("/_dashboard")({ component: DashboardLayout })

function DashboardLayout() {
    const params = useParams({ strict: false }) as { serverId?: unknown; section?: unknown }
    const search = useSearch({ strict: false }) as { authError?: unknown }
    const navigate = useNavigate()
    const server = isServerId(params.serverId) ? params.serverId : undefined
    const section = isSectionId(params.section) && params.section !== "overview" ? params.section : undefined
    const location = useMemo<DashboardLocation>(() => ({ server, section }), [server, section])
    const authError = parseAuthError(search.authError)
    const handleNavigate = useCallback(
        (next: DashboardLocation, options?: NavigateOptions) => {
            void navigate({ ...dashboardRouteTarget(next), ...(options?.replace ? { replace: true } : {}) })
        },
        [navigate],
    )
    return (
        <>
            <Dashboard location={location} authError={authError} navigate={handleNavigate} />
            <Outlet />
        </>
    )
}
