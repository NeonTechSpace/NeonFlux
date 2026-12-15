import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useRef, useState } from "react"
import type { VerificationView } from "@neonflux/backend/verification-contracts"
import { VERIFICATION_SOLVE_TTL, type SparkSample } from "@neonflux/contracts/motion-captcha"
import { MotionToggle, useMotionPreference } from "./motion-preference"
import { clearCatalogCache } from "./catalog"
import { parseAuthError, type AuthError } from "./dashboard-location"
import { clearAllDrafts } from "./drafts"
import { SessionProvider, SignIn, useSession, type SessionBootstrap } from "./session"
import { BrandMark } from "./brand-mark"
import { MotionCanvas } from "./motion-canvas"
import { Turnstile } from "./turnstile"

type VerificationPageView = VerificationView & { turnstileSiteKey?: string }
const solveSeconds = VERIFICATION_SOLVE_TTL / 1000
const attemptsText = (count: number) => count + (count === 1 ? " attempt" : " attempts")

function VerificationCardSkeleton({ includeFooter = false }: { includeFooter?: boolean }) {
    return (
        <div className="verification-skeleton" aria-hidden="true">
            <span className="skeleton-bar verification-skeleton-title" />
            <div className="skeleton-text-lines">
                <span className="skeleton-bar" style={{ width: "96%", height: "13px" }} />
                <span className="skeleton-bar" style={{ width: "80%", height: "13px" }} />
            </div>
            <span className="skeleton-bar" style={{ width: "74%", height: "11px" }} />
            <div className="verification-privacy verification-privacy-skeleton">
                <span className="skeleton-bar" style={{ width: "92%", height: "11px" }} />
                <span className="skeleton-bar" style={{ width: "78%", height: "11px" }} />
            </div>
            <div className="turnstile-slot">
                <div className="skeleton-well verification-turnstile-skeleton">
                    <span className="verification-turnstile-left">
                        <span className="skeleton-block verification-turnstile-check" />
                        <span className="skeleton-bar" style={{ width: "124px", height: "12px" }} />
                    </span>
                    <span className="skeleton-pill" style={{ width: "56px", height: "18px" }} />
                </div>
            </div>
            <span className="skeleton-bar verification-action-skeleton" />
            {includeFooter && (
                <div className="verification-assistance verification-assistance-skeleton">
                    <span className="skeleton-bar" style={{ width: "168px", height: "12px" }} />
                </div>
            )}
        </div>
    )
}

function CopyButton({ value, label }: { value: string; label: string }) {
    const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle")
    const timerRef = useRef<number | undefined>(undefined)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
        }
    }, [])
    const setTemporaryState = (next: "copied" | "failed") => {
        if (!mountedRef.current) return
        setCopyState(next)
        if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => setCopyState("idle"), 2000)
    }
    return (
        <button
            type="button"
            className={
                "secondary copy-button" +
                (copyState === "copied" ? " is-copied" : copyState === "failed" ? " is-failed" : "")
            }
            aria-label={
                copyState === "copied"
                    ? `${label} copied`
                    : copyState === "failed"
                      ? `Select ${label} to copy`
                      : `Copy ${label}`
            }
            onClick={async () => {
                if (!navigator.clipboard?.writeText) {
                    setTemporaryState("failed")
                    return
                }
                try {
                    await navigator.clipboard.writeText(value)
                    setTemporaryState("copied")
                } catch {
                    setTemporaryState("failed")
                }
            }}
        >
            {copyState === "copied" ? "Copied" : copyState === "failed" ? "Select to copy" : "Copy"}
        </button>
    )
}

export function VerificationPage({
    token,
    authError,
    onClearAuthError,
    initialBootstrap,
}: {
    token: string
    authError?: AuthError | undefined
    onClearAuthError?: (() => void) | undefined
    initialBootstrap?: SessionBootstrap | undefined
}) {
    return (
        <SessionProvider initialBootstrap={initialBootstrap}>
            <VerificationSession token={token} authError={authError} onClearAuthError={onClearAuthError} />
        </SessionProvider>
    )
}
function VerificationSession({
    token,
    authError,
    onClearAuthError,
}: {
    token: string
    authError?: AuthError | undefined
    onClearAuthError?: (() => void) | undefined
}) {
    const session = useSession()
    const queryClient = useQueryClient()
    const motion = useMotionPreference()
    const [signingOut, setSigningOut] = useState(false)
    const [logoutError, setLogoutError] = useState("")
    const mountedRef = useRef(true)
    const signingOutRef = useRef(false)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            signingOutRef.current = false
        }
    }, [])
    const resolvedAuthError = parseAuthError(authError)
    const clearAuthErrorRef = useRef(onClearAuthError)
    clearAuthErrorRef.current = onClearAuthError
    const hasSession = Boolean(session.data)
    useEffect(() => {
        if (!hasSession) return
        if (resolvedAuthError && clearAuthErrorRef.current) {
            clearAuthErrorRef.current()
            return
        }
        if (
            !clearAuthErrorRef.current &&
            typeof window !== "undefined" &&
            typeof window.history?.replaceState === "function"
        ) {
            const url = new URL(window.location.href)
            if (url.searchParams.has("authError")) {
                url.searchParams.delete("authError")
                window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`)
            }
        }
    }, [hasSession, resolvedAuthError])
    const handleSessionExpired = useCallback(async () => {
        clearCatalogCache()
        const result = await session.refetch()
        return result.data === null
    }, [session.refetch])
    const signOut = async () => {
        if (signingOutRef.current || signingOut) return
        signingOutRef.current = true
        setSigningOut(true)
        setLogoutError("")
        try {
            const response = await fetch("/api/session", { method: "DELETE" })
            if (!response.ok) throw new Error()
            clearAllDrafts()
            clearCatalogCache()
            const result = await session.refetch()
            if (result.isError) queryClient.setQueryData(["session"], null)
        } catch {
            if (mountedRef.current) setLogoutError("Sign-out failed. Try again")
        } finally {
            signingOutRef.current = false
            if (mountedRef.current) setSigningOut(false)
        }
    }
    return (
        <main className="verification-main">
            <header className="verification-brand">
                <a className="verification-brand-link" href="/">
                    <BrandMark size="sm" />
                    <span>
                        Neon<span className="brand-flux">Flux</span>
                    </span>
                </a>
                <div className="verification-brand-actions">
                    <span>Server access</span>
                    <MotionToggle enabled={motion.enabled} onToggle={motion.toggle} />
                    {session.data && (
                        <button
                            type="button"
                            className="ghost-action"
                            disabled={signingOut}
                            onClick={() => void signOut()}
                        >
                            {signingOut ? "Signing out…" : "Sign out"}
                        </button>
                    )}
                </div>
            </header>
            {logoutError && (
                <p className="notice error" role="alert">
                    {logoutError}
                </p>
            )}
            {!token ? (
                <section className="panel verification-card">
                    <h1>Server verification</h1>
                    <p className="notice error" role="alert">
                        This verification link is invalid. Return to the server and react to the verification panel for
                        a new link
                    </p>
                </section>
            ) : (
                <>
                    {session.isPending && (
                        <section className="panel verification-card" aria-busy="true">
                            <div className="verification-heading">
                                <div>
                                    <h1>Server verification</h1>
                                    <p role="status" aria-live="polite" className="muted">
                                        Checking sign-in…
                                    </p>
                                </div>
                            </div>
                            <VerificationCardSkeleton includeFooter />
                        </section>
                    )}
                    {session.isError && (
                        <p className="notice error" role="alert">
                            <span>Sign-in is temporarily unavailable</span>
                            <button
                                type="button"
                                className="secondary"
                                disabled={session.isFetching}
                                onClick={() => void session.refetch({ cancelRefetch: false })}
                            >
                                Try again
                            </button>
                        </p>
                    )}
                    {session.data === null && (
                        <SignIn
                            returnTo={"/verify?token=" + token}
                            authError={onClearAuthError ? (resolvedAuthError ?? null) : resolvedAuthError}
                        />
                    )}
                    {session.data && (
                        <VerificationChallenge
                            token={token}
                            userName={session.data.user.name}
                            onSessionExpired={handleSessionExpired}
                        />
                    )}
                </>
            )}
        </main>
    )
}
export function VerificationChallenge({
    token,
    userName,
    onSessionExpired,
}: {
    token: string
    userName: string
    onSessionExpired?: (() => Promise<boolean>) | undefined
}) {
    const [view, setView] = useState<VerificationPageView>(),
        [path, setPath] = useState<SparkSample[]>([]),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(""),
        [failedOperation, setFailedOperation] = useState<"inspect" | "start" | "answer" | null>(null),
        [final, setFinal] = useState("")
    const [turnstileToken, setTurnstileToken] = useState(""),
        [turnstileReset, setTurnstileReset] = useState(0)
    const [now, setNow] = useState(Date.now()),
        [assistanceOpen, setAssistanceOpen] = useState(false)
    const mountedRef = useRef(true)
    const inFlightRef = useRef(false)
    const seqRef = useRef(0)
    const abortRef = useRef<AbortController | null>(null)
    const prevTokenRef = useRef(token)
    const pollDelay = useRef(2000)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            inFlightRef.current = false
            seqRef.current++
            abortRef.current?.abort()
            abortRef.current = null
        }
    }, [])
    async function request(operation: "inspect" | "start" | "answer", trace = path, options?: { force?: boolean }) {
        if (!options?.force && (inFlightRef.current || busy)) return
        if (operation === "start" && !turnstileToken) return
        abortRef.current?.abort()
        const controller = new AbortController()
        abortRef.current = controller
        inFlightRef.current = true
        const seq = ++seqRef.current
        setBusy(true)
        setError("")
        setFailedOperation(null)
        try {
            const response = await fetch("/api/verification", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify(
                    operation === "answer"
                        ? { operation, challengeId: view?.challengeId, path: trace }
                        : { operation, linkToken: token, ...(operation === "start" ? { turnstileToken } : {}) },
                ),
            })
            if (!mountedRef.current || seqRef.current !== seq) return
            if (!response.ok) {
                const body = (await response.json().catch(() => ({}))) as { error?: string; final?: boolean }
                if (!mountedRef.current || seqRef.current !== seq) return
                if (response.status === 401) {
                    if (onSessionExpired) {
                        const expired = await onSessionExpired()
                        if (!mountedRef.current || seqRef.current !== seq || expired) return
                    }
                    setFinal(body.error ?? "Your sign-in expired. Sign in again, then reopen the verification link")
                    return
                }
                if (body.final && body.error) {
                    setFinal(body.error)
                    return
                }
                if (response.status >= 400 && response.status < 500 && body.error) {
                    setError(body.error)
                    setFailedOperation(operation)
                    return
                }
                throw new Error()
            }
            const next = (await response.json()) as VerificationPageView
            if (!mountedRef.current || seqRef.current !== seq) return
            setNow(Date.now())
            setView(next)
            if (
                operation !== "inspect" ||
                next.challengeId !== view?.challengeId ||
                next.status !== view?.status ||
                next.attemptsRemaining !== view?.attemptsRemaining ||
                next.motionFrames !== view?.motionFrames
            )
                setPath([])
        } catch {
            if (!mountedRef.current || seqRef.current !== seq || controller.signal.aborted) return
            setFailedOperation(operation)
            setError(
                operation === "inspect" && (view?.status === "solved" || view?.status === "redeemed")
                    ? "Access could not be checked. Try again when the connection is back"
                    : operation === "start"
                      ? "Verification could not start. Complete the browser check again, then retry or request staff assistance"
                      : "Verification could not complete. " +
                        (trace.length ? "Your path has been kept. " : "") +
                        "Check your account, link and connection, then try again",
            )
        } finally {
            if (abortRef.current === controller) abortRef.current = null
            if (seqRef.current === seq) {
                inFlightRef.current = false
                if (mountedRef.current) {
                    if (operation === "start") {
                        setTurnstileToken("")
                        setTurnstileReset((value) => value + 1)
                    }
                    setBusy(false)
                }
            }
        }
    }
    useEffect(() => {
        if (prevTokenRef.current !== token) {
            prevTokenRef.current = token
            pollDelay.current = 2000
            setAssistanceOpen(false)
            abortRef.current?.abort()
            abortRef.current = null
            seqRef.current++
            inFlightRef.current = false
            setView(undefined)
            setPath([])
            setBusy(false)
            setError("")
            setFailedOperation(null)
            setFinal("")
            setTurnstileToken("")
            setTurnstileReset((value) => value + 1)
            setNow(Date.now())
        }
        void request("inspect", [], { force: true })
        return () => {
            abortRef.current?.abort()
            abortRef.current = null
            seqRef.current++
            inFlightRef.current = false
        }
    }, [token])
    const remaining = view
        ? Math.max(0, Math.ceil(((view.status === "issued" ? view.linkExpiresAt : view.expiresAt) - now) / 1000))
        : 0
    const expired =
        view?.status === "expired" || ((view?.status === "issued" || view?.status === "started") && remaining === 0)
    const ticking = (view?.status === "issued" || view?.status === "started") && !expired && !final
    useEffect(() => {
        if (!ticking) return
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [ticking])
    const active = view?.status === "started" && !expired && !final,
        solved = view?.status === "solved" || view?.status === "redeemed",
        pending = solved && !view.deliveryOutcome && !final,
        review = `${view?.prefix ?? "!"}verify review`
    // Inspect only while this page is visible. Stop on errors so a rate limit or outage needs an explicit retry.
    useEffect(() => {
        if (!pending || busy || error) return
        let timer: number | undefined
        const schedule = () => {
            window.clearTimeout(timer)
            if (document.hidden) return
            timer = window.setTimeout(() => {
                if (document.hidden) return
                pollDelay.current = Math.min(30000, pollDelay.current * 2)
                void request("inspect")
            }, pollDelay.current)
        }
        schedule()
        document.addEventListener("visibilitychange", schedule)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener("visibilitychange", schedule)
        }
    }, [pending, busy, error, token, view])
    return (
        <section className="panel verification-card">
            <div className="verification-heading">
                <div>
                    <h1>Server verification</h1>
                    <p className="muted">Signed in as {userName}</p>
                </div>
                {view?.status === "started" && !final && (
                    <div
                        className={"verification-timer" + (remaining <= 15 ? " low" : "")}
                        role="timer"
                        aria-label={remaining + " seconds remaining"}
                    >
                        <svg viewBox="0 0 60 60" aria-hidden="true">
                            <circle className="timer-track" cx="30" cy="30" r="26" />
                            <circle
                                className="timer-value"
                                cx="30"
                                cy="30"
                                r="26"
                                pathLength={solveSeconds}
                                strokeDasharray={solveSeconds}
                                strokeDashoffset={solveSeconds - Math.min(solveSeconds, remaining)}
                            />
                        </svg>
                        <strong>
                            {remaining}
                            <small>sec</small>
                        </strong>
                    </div>
                )}
            </div>
            {final && (
                <p className="notice error" role="alert">
                    {final}
                </p>
            )}
            {!view && !error && !final && (
                <div aria-busy="true">
                    <p role="status" className="visually-hidden">
                        Loading your verification request…
                    </p>
                    <VerificationCardSkeleton />
                </div>
            )}
            {view && !solved && !view.deliveryExpired && !final && (
                <details
                    className="verification-assistance"
                    onToggle={(event) => setAssistanceOpen(event.currentTarget.open)}
                >
                    <summary>Request staff assistance</summary>
                    <p>
                        Send the reference privately to server staff for manual review. Keep the verification link
                        private
                    </p>
                    <p className="verification-ref-row">
                        <span>
                            Your request reference: <code>{view.challengeId}</code>
                        </span>
                        <CopyButton value={view.challengeId} label="request reference" />
                    </p>
                    <p className="verification-ref-row">
                        <span>
                            Give them this reference and ask an administrator to run this in the server{" "}
                            <code>
                                {review} {view.challengeId}
                            </code>
                        </span>
                        <CopyButton value={`${review} ${view.challengeId}`} label="review command" />
                    </p>
                    <button type="button" className="secondary" disabled={busy} onClick={() => request("inspect")}>
                        Check review status
                    </button>
                </details>
            )}
            {view?.status === "issued" && !expired && !final && (
                <>
                    <h2>Guide the spark</h2>
                    <p>
                        Follow the moving current from the start into the goal ring. Drag the spark, or focus the field
                        and use the arrow keys
                    </p>
                    <p className="muted">
                        You get {attemptsText(view.attemptsRemaining)} and {solveSeconds} seconds once you start. If
                        motion is uncomfortable, request staff assistance above
                    </p>
                    <aside className="verification-privacy" aria-label="Verification privacy notice">
                        <p>
                            Protected by{" "}
                            <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noreferrer">
                                Cloudflare Turnstile
                            </a>
                            . NeonFlux does not save your IP or track you across servers
                        </p>
                        <p>
                            Prefer human review? Ask staff to run{" "}
                            <code>
                                {review} {view.challengeId}
                            </code>
                            . DM <code>!mydata</code> to NeonFlux to export or delete your data
                        </p>
                    </aside>
                    {view.turnstileSiteKey ? (
                        <Turnstile
                            siteKey={view.turnstileSiteKey}
                            resetKey={turnstileReset}
                            onToken={setTurnstileToken}
                        />
                    ) : (
                        <p className="notice error" role="alert">
                            Browser verification is not configured. Ask server staff for assistance
                        </p>
                    )}
                    <button
                        type="button"
                        className="verification-action"
                        disabled={busy || !turnstileToken}
                        onClick={() => request("start")}
                    >
                        {busy ? "Starting…" : "Start challenge"}
                    </button>
                </>
            )}
            {active && (
                <>
                    <h2>Guide the spark</h2>
                    <p id="challenge-instruction">{view.instruction}</p>
                    <MotionCanvas
                        frames={view.motionFrames ?? ""}
                        paused={assistanceOpen || busy || path.length > 0}
                        resetKey={view.attemptsRemaining}
                        onComplete={(trace) => {
                            setPath(trace)
                            void request("answer", trace)
                        }}
                    />
                    <div className="verification-play-status">
                        <span>{attemptsText(view.attemptsRemaining)} remaining</span>
                        <span role="status">
                            {busy
                                ? "Checking your path…"
                                : path.length
                                  ? "Path ready to submit"
                                  : view.attemptsRemaining < 2
                                    ? "Stay in the current and try again from the start"
                                    : "Stay in the current until you reach the ring"}
                        </span>
                    </div>
                    {path.length > 0 && !busy && (
                        <button
                            type="button"
                            className="verification-action"
                            disabled={busy}
                            onClick={() => request("answer")}
                        >
                            Submit path again
                        </button>
                    )}
                </>
            )}
            {expired && !final && (
                <div className="verification-result expired" role="alert">
                    <span className="result-mark" aria-hidden="true">
                        <svg className="result-icon" viewBox="0 0 24 24">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M12 7v5l3 2" />
                        </svg>
                    </span>
                    {view?.deliveryExpired ? (
                        <>
                            <h2>Access was not confirmed in time</h2>
                            <p>
                                The challenge passed. Check <code>{view.prefix ?? "!"}verify status</code> in the server
                                and ask staff for help if access is missing
                            </p>
                        </>
                    ) : (
                        <>
                            <h2>Time's up</h2>
                            <p>Return to the server and react to the verification panel for a new link</p>
                        </>
                    )}
                </div>
            )}
            {view?.status === "failed" && !final && (
                <div className="verification-result failed" role="alert">
                    <span className="result-mark" aria-hidden="true">
                        <svg className="result-icon" viewBox="0 0 24 24">
                            <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                    </span>
                    <h2>No attempts remaining</h2>
                    <p>
                        Return to the server and react to the verification panel for a new link, or request staff
                        assistance above
                    </p>
                </div>
            )}
            {pending && (
                <div className="verification-result" role="status">
                    <h2>Challenge passed</h2>
                    <p>Access is pending. If the role does not arrive, ask server staff to check your access</p>
                </div>
            )}
            {solved && view.deliveryOutcome && !final && (
                <div
                    className={"verification-result " + (view.deliveryOutcome === "failed" ? "warning" : "success")}
                    role={view.deliveryOutcome === "failed" ? "alert" : "status"}
                >
                    <span className="result-mark" aria-hidden="true">
                        {view.deliveryOutcome === "failed" ? (
                            <svg className="result-icon" viewBox="0 0 24 24">
                                <path d="M12 7v6M12 17h.01" />
                            </svg>
                        ) : (
                            <svg className="result-icon" viewBox="0 0 24 24">
                                <path d="M5 13l4 4L19 7" />
                            </svg>
                        )}
                    </span>
                    <h2>{view.deliveryOutcome === "failed" ? "Role delivery failed" : "Verification complete"}</h2>
                    <p>
                        {view.deliveryOutcome === "succeeded"
                            ? "Your access role was applied"
                            : "The challenge passed, but the role could not be applied. Ask server staff for assistance"}
                    </p>
                </div>
            )}
            {pending && !error && (
                <button
                    type="button"
                    disabled={busy}
                    className="secondary verification-action"
                    onClick={() => request("inspect")}
                >
                    Check access status
                </button>
            )}
            {error && !final && (
                <p className="notice error" role="alert">
                    <span>{error}</span>
                    {failedOperation !== "start" && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                                request(failedOperation === "answer" && path.length > 0 ? "answer" : "inspect")
                            }
                        >
                            Try again
                        </button>
                    )}
                </p>
            )}
        </section>
    )
}
