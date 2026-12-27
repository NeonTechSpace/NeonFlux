import {
    createFileRoute,
    Outlet,
    useBlocker,
    useLocation,
    useNavigate,
    useParams,
    useSearch,
} from "@tanstack/react-router"
import { useCallback, useMemo } from "react"
import { ownFeature, ownPages } from "@neonflux/contracts/own-pages"
import {
    Dashboard,
    isAreaId,
    isSectionId,
    isServerId,
    parseAuthError,
    type AuthError,
    type DashboardLocation,
    type NavigateOptions,
} from "../dashboard"
import { hasTemporaryDraft } from "../drafts"
import { loadSessionBootstrap } from "../session-bootstrap"

export function dashboardRouteTarget(location: DashboardLocation, authError?: AuthError) {
    const server = isServerId(location.server) ? location.server : undefined
    const section = isSectionId(location.section) && location.section !== "overview" ? location.section : undefined
    const search = { authError }
    if (location.own) {
        const page = ownPages[location.own]
        if (server) return { to: "/servers/$serverId/me/$page" as const, params: { serverId: server, page }, search }
        return { to: "/me/$page" as const, params: { page }, search }
    }
    // An area's page shares the section's place in the path
    const page = section ?? (isAreaId(location.area) ? location.area : undefined)
    if (server && page)
        return { to: "/servers/$serverId/$section" as const, params: { serverId: server, section: page }, search }
    if (server) return { to: "/servers/$serverId" as const, params: { serverId: server }, search }
    if (page) return { to: "/$section" as const, params: { section: page }, search }
    return { to: "/" as const, search }
}

// One pathless layout keeps the dashboard session and live client mounted while the path switches servers or sections
export const Route = createFileRoute("/_dashboard")({
    loader: () => loadSessionBootstrap(),
    staleTime: Infinity,
    gcTime: Infinity,
    shouldReload: false,
    component: DashboardLayout,
})

function DashboardLayout() {
    const bootstrap = Route.useLoaderData()
    const params = useParams({ strict: false }) as { serverId?: unknown; section?: unknown; page?: unknown }
    const search = useSearch({ strict: false }) as { authError?: unknown }
    const navigate = useNavigate()
    const server = isServerId(params.serverId) ? params.serverId : undefined
    const section = isSectionId(params.section) && params.section !== "overview" ? params.section : undefined
    const area = isAreaId(params.section) ? params.section : undefined
    const own = ownFeature(params.page)
    const target = useLocation({ select: (location) => location.hash })
    const location = useMemo<DashboardLocation>(
        () => ({ server, section, area, own, target }),
        [server, section, area, own, target],
    )
    useBlocker({
        shouldBlockFn: ({ current, next }) =>
            current.pathname !== next.pathname &&
            hasTemporaryDraft() &&
            !window.confirm("Some edits could not be stored. Leave and lose those edits?"),
        enableBeforeUnload: hasTemporaryDraft,
    })
    const authError = parseAuthError(search.authError)
    const handleNavigate = useCallback(
        (next: DashboardLocation, options?: NavigateOptions) => {
            void navigate({
                ...dashboardRouteTarget(next),
                hash: next.target ?? "",
                ...(options?.replace ? { replace: true } : {}),
            })
        },
        [navigate],
    )
    return (
        <>
            <Dashboard
                location={location}
                authError={authError}
                navigate={handleNavigate}
                initialBootstrap={bootstrap}
            />
            <Outlet />
        </>
    )
}
