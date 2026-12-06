import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { ReactNode } from "react"
import type { WebSession } from "./dashboard-api"
import { parseAuthError, type AuthError } from "./dashboard-location"
import { BrandMark } from "./brand-mark"

export function SessionProvider({ children }: { children: ReactNode }) {
    const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
// Read access lasts five minutes per refresh while the tab is visible. Background tabs stop polling to avoid
// re-running live Convex queries, and visibility/focus listeners re-verify immediately when the user returns
export function useSession() {
    return useQuery<WebSession | null>({
        queryKey: ["session"],
        queryFn: async ({ signal }) => {
            for (let attempt = 0; attempt < 6; attempt++) {
                const response = await fetch("/api/session", { method: "POST", credentials: "same-origin", signal })
                if (response.status === 401) return null
                if (response.status === 503 && attempt < 5) {
                    const retryAfter = Number(response.headers.get("retry-after"))
                    if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 5) {
                        const delayMs = Math.min(5000, Math.max(retryAfter * 1000, (attempt + 1) * 1000))
                        await new Promise<void>((resolve, reject) => {
                            const onAbort = () => {
                                clearTimeout(timer)
                                reject(new DOMException("Aborted", "AbortError"))
                            }
                            const timer = setTimeout(() => {
                                signal.removeEventListener("abort", onAbort)
                                resolve()
                            }, delayMs)
                            if (signal.aborted) onAbort()
                            else signal.addEventListener("abort", onAbort, { once: true })
                        })
                        continue
                    }
                }
                if (!response.ok) throw new Error("Unable to refresh sign-in")
                return response.json() as Promise<WebSession>
            }
            throw new Error("Unable to refresh sign-in")
        },
        staleTime: 60 * 1000,
        refetchInterval: 3 * 60 * 1000,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
    })
}
function authErrorNotice(error: AuthError): string {
    switch (error) {
        case "configuration":
            return "Sign-in is not set up right on this site. Check the server log for the missing setting"
        case "denied":
            return "Sign-in was cancelled. Try signing in again"
        case "state":
            return "Your sign-in link expired. Try signing in again"
        case "unavailable":
            return "Could not finish signing in with Fluxer. Try again shortly"
    }
}
export function SignIn({ returnTo = "/", authError }: { returnTo?: string; authError?: AuthError | null | undefined }) {
    const error =
        authError !== undefined
            ? parseAuthError(authError)
            : typeof window !== "undefined"
              ? parseAuthError(new URLSearchParams(window.location.search).get("authError"))
              : undefined
    return (
        <section className="panel status-card sign-in">
            <div className="status-card-emblem">
                <BrandMark size="lg" />
            </div>
            <p className="eyebrow">NeonFlux dashboard</p>
            <h2>Sign in to continue</h2>
            <p className="status-card-copy">Manage your servers or open member features with your Fluxer account</p>
            {error && (
                <p className="notice error" role="alert">
                    {authErrorNotice(error)}
                </p>
            )}
            <div className="status-card-actions">
                <a className="button button-primary" href={`/auth/fluxer?returnTo=${encodeURIComponent(returnTo)}`}>
                    <span>Sign in with Fluxer</span>
                    <svg className="icon button-arrow" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 12h14" />
                        <path d="M13 6l6 6-6 6" />
                    </svg>
                </a>
            </div>
            <p className="status-card-note">
                DM <code>!mydata</code> to NeonFlux to export or delete your data
            </p>
        </section>
    )
}
