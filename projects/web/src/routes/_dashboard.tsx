import { createFileRoute, Outlet, useNavigate, useParams } from "@tanstack/react-router"
import { Dashboard, isSectionId, isServerId, type DashboardLocation } from "../dashboard"

export function dashboardRouteTarget(location: DashboardLocation) {
    const server = isServerId(location.server) ? location.server : undefined
    const section = isSectionId(location.section) && location.section !== "overview" ? location.section : undefined
    if (server && section) return { to: "/servers/$serverId/$section" as const, params: { serverId: server, section } }
    if (server) return { to: "/servers/$serverId" as const, params: { serverId: server } }
    if (section) return { to: "/$section" as const, params: { section } }
    return { to: "/" as const }
}

// One pathless layout keeps the dashboard session and live client mounted while the path switches servers or sections
export const Route = createFileRoute("/_dashboard")({ component: DashboardLayout })

function DashboardLayout() {
    const params = useParams({ strict: false }) as { serverId?: unknown; section?: unknown }
    const navigate = useNavigate()
    const location: DashboardLocation = {
        server: isServerId(params.serverId) ? params.serverId : undefined,
        section: isSectionId(params.section) && params.section !== "overview" ? params.section : undefined,
    }
    return (
        <>
            <Dashboard location={location} navigate={(next) => void navigate(dashboardRouteTarget(next))} />
            <Outlet />
        </>
    )
}
