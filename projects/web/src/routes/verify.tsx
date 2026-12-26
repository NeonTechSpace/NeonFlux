import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useCallback } from "react"
import { parseAuthError, type AuthError } from "../dashboard-location"
import { loadSessionBootstrap } from "../session-bootstrap"
import { VerificationPage } from "../verification-page"

export const Route = createFileRoute("/verify")({
    validateSearch: (search: Record<string, unknown>): { token: string; authError?: AuthError | undefined } => ({
        token: typeof search.token === "string" && /^[a-f0-9]{32}$/.test(search.token) ? search.token : "",
        authError: parseAuthError(search.authError),
    }),
    loader: () => loadSessionBootstrap(),
    staleTime: Infinity,
    gcTime: Infinity,
    shouldReload: false,
    head: () => ({
        meta: [
            { name: "referrer", content: "no-referrer" },
            { name: "robots", content: "noindex, nofollow" },
            { title: "Get into the server · NeonFlux" },
        ],
    }),
    component: VerifyRoute,
})

function VerifyRoute() {
    const bootstrap = Route.useLoaderData()
    const { token, authError } = Route.useSearch()
    const navigate = useNavigate()
    const clearAuthError = useCallback(() => {
        void navigate({ to: "/verify", search: { token, authError: undefined }, replace: true })
    }, [navigate, token])
    return (
        <VerificationPage
            token={token}
            authError={authError}
            onClearAuthError={clearAuthError}
            initialBootstrap={bootstrap}
        />
    )
}
