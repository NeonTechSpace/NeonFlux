import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { createContext, useContext, useState } from "react"
import type { ReactNode } from "react"
import type { SessionBootstrap, WebSession } from "./dashboard-api"
import { parseAuthError, type AuthError } from "./dashboard-location"
import { BrandMark } from "./brand-mark"

export type { SessionBootstrap }

const SESSION_ADMISSION_MS = 5 * 60 * 1000
const UNKNOWN_BOOTSTRAP: SessionBootstrap = { status: "unknown" }
const SessionBootstrapContext = createContext<SessionBootstrap>(UNKNOWN_BOOTSTRAP)

export function useSessionBootstrap(): SessionBootstrap {
    return useContext(SessionBootstrapContext)
}

export function sessionBootstrapUpdatedAt(
    leaseRemainingMs: number | undefined,
    now: number = Date.now(),
    expiresAt?: number,
): number {
    if (typeof leaseRemainingMs === "number" && Number.isFinite(leaseRemainingMs)) {
        const remaining = Math.max(0, Math.min(SESSION_ADMISSION_MS, leaseRemainingMs))
        return Math.max(0, now - Math.max(0, SESSION_ADMISSION_MS - remaining))
    }
    if (typeof expiresAt === "number" && Number.isFinite(expiresAt)) {
        return Math.max(0, Math.min(now, expiresAt - SESSION_ADMISSION_MS))
    }
    return now
}

export function SessionProvider({
    children,
    initialBootstrap,
}: {
    children: ReactNode
    initialBootstrap?: SessionBootstrap | undefined
}) {
    const [client] = useState(() => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        if (initialBootstrap?.status === "authenticated") {
            const leaseRemainingMs = initialBootstrap.leaseRemainingMs ?? initialBootstrap.session.leaseRemainingMs
            queryClient.setQueryData<WebSession | null>(["session"], initialBootstrap.session, {
                updatedAt: sessionBootstrapUpdatedAt(leaseRemainingMs, Date.now(), initialBootstrap.session.expiresAt),
            })
        } else if (initialBootstrap?.status === "unauthenticated") {
            queryClient.setQueryData<WebSession | null>(["session"], null, { updatedAt: Date.now() })
        }
        return queryClient
    })
    return (
        <SessionBootstrapContext.Provider value={initialBootstrap ?? UNKNOWN_BOOTSTRAP}>
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SessionBootstrapContext.Provider>
    )
}
/** Where signing out is asked for, in this browser alone or on every device */
export const signOutAddress = (everywhere: boolean) => (everywhere ? "/api/session?everywhere=1" : "/api/session")
/** How long a tab waits for another one, so a tab that hangs never keeps the others signed out */
const TAB_TURN_MS = 10_000
/**
 * Lets one tab at a time renew the sign-in. Every tab sends the same cookie and Fluxer takes each refresh token only once, so of two
 * renewals at the same moment one would fail and end the session
 */
async function oneTabAtATime<T>(locks: LockManager, work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const waiting = new AbortController(),
        stop = () => waiting.abort(),
        timer = setTimeout(stop, TAB_TURN_MS)
    signal.addEventListener("abort", stop, { once: true })
    let started = false
    try {
        return await locks.request("neonflux-session", { signal: waiting.signal }, () => {
            started = true
            clearTimeout(timer)
            return work()
        })
    } catch (error) {
        if (started || signal.aborted) throw error
        return work()
    } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", stop)
    }
}
const REFRESH_MS = 3 * 60 * 1000
/** How soon a failed check runs again by itself. Read access lasts a while longer, so nobody notices one that works by then */
const FAILED_REFRESH_MS = 30_000
/** The pauses between the tries of one check, for an outage of some seconds */
const RETRY_MS = [2000, 3000, 5000]
const MAX_RENEWALS = 6
function pause(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer)
            reject(new DOMException("Aborted", "AbortError"))
        }
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort)
            resolve()
        }, ms)
        if (signal.aborted) onAbort()
        else signal.addEventListener("abort", onAbort, { once: true })
    })
}
// Read access lasts five minutes per refresh while the tab is visible. Background tabs stop polling to avoid
// re-running live Convex queries, and visibility/focus listeners re-verify immediately when the user returns
export function useSession() {
    return useQuery<WebSession | null>({
        queryKey: ["session"],
        queryFn: async ({ signal }) => {
            for (let attempt = 0, failures = 0; attempt < MAX_RENEWALS; attempt++) {
                const renew = () => fetch("/api/session", { method: "POST", credentials: "same-origin", signal }),
                    locks = navigator.locks as LockManager | undefined
                let response: Response | undefined
                try {
                    response = await (locks ? oneTabAtATime(locks, renew, signal) : renew())
                } catch (error) {
                    if (signal.aborted) throw error
                }
                if (response?.status === 401) return null
                if (response?.ok) return response.json() as Promise<WebSession>
                // The website answered and will say the same again
                if (response && response.status < 500) break
                // Another request is renewing the sign-in right now, which takes a few seconds
                const wait = Number(response?.headers.get("retry-after"))
                const ms =
                    wait > 0 && wait <= 5 ? Math.min(5, Math.max(wait, attempt + 1)) * 1000 : RETRY_MS[failures++]
                if (ms === undefined || attempt === MAX_RENEWALS - 1) break
                await pause(ms, signal)
            }
            throw new Error("Unable to refresh sign-in")
        },
        staleTime: 2 * 60 * 1000,
        refetchInterval: (query) =>
            query.state.data === null ? false : query.state.status === "error" ? FAILED_REFRESH_MS : REFRESH_MS,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: (query) => query.state.data !== null,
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
        case "busy":
            return "Too many sign-ins from this connection. Wait a minute, then try again"
        case "address":
            return "Sign-in works only at the dashboard's own address, which this page now has. If this comes back, the host has to correct NEONFLUX_WEBSITE_URL"
    }
}
export function SignIn({
    returnTo = "/",
    authError,
    title = "Sign in to NeonFlux",
    about,
}: {
    returnTo?: string
    authError?: AuthError | null | undefined
    title?: string
    about?: string
}) {
    const error =
        authError !== undefined
            ? parseAuthError(authError)
            : typeof window !== "undefined"
              ? parseAuthError(new URLSearchParams(window.location.search).get("authError"))
              : undefined
    return (
        <section className="lobby-card">
            <BrandMark size="lg" />
            <h1>{title}</h1>
            {about && <p>{about}</p>}
            {error && (
                <p className="notice error" role="alert">
                    {authErrorNotice(error)}
                </p>
            )}
            <a className="button button-primary" href={`/auth/fluxer?returnTo=${encodeURIComponent(returnTo)}`}>
                Sign in with Fluxer
            </a>
        </section>
    )
}
