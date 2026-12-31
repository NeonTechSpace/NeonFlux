import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { VerificationRide, VerificationView } from "@neonflux/backend/verification-contracts"
import {
    MOTION_CAPTCHA_VERSION,
    VERIFICATION_ATTEMPTS,
    VERIFICATION_RETRY_WAIT,
    VERIFICATION_SOLVE_TTL,
} from "@neonflux/contracts/motion-captcha"
import { clearCatalogCache } from "./catalog"
import { parseAuthError, type AuthError } from "./dashboard-location"
import { clearAllDrafts } from "./drafts"
import { SessionProvider, SignIn, signOutAddress, useSession, type SessionBootstrap } from "./session"
import { MotionCanvas, MotionNote, type SendRide, useReducedMotion } from "./motion-canvas"
import { ArtEmblem } from "./neonflux-art"
import { AccountContext, TopBar, type Account } from "./shell"
import { Turnstile } from "./turnstile"

type VerificationPageView = VerificationView & { turnstileSiteKey?: string; now?: number }
const solveSeconds = VERIFICATION_SOLVE_TTL / 1000
/** The page asks this often whether the role arrived, most of which do within seconds, and then ever less */
const POLL_MS = 2000,
    QUICK_POLLS = 10
const triesText = (count: number) => count + (count === 1 ? " try" : " tries")
const heading = "One quick check"

/** What the page says on one side, and the check itself on the other. On a folding phone each gets its own screen */
function Gate({ words, children }: { words: ReactNode; children?: ReactNode }) {
    return (
        <div className="gate">
            <div className="gate-words">{words}</div>
            {children && <div className="gate-check">{children}</div>}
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
    const signOut = async (everywhere = false) => {
        if (signingOutRef.current || signingOut) return
        signingOutRef.current = true
        setSigningOut(true)
        setLogoutError("")
        try {
            const response = await fetch(signOutAddress(everywhere), { method: "DELETE" })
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
    const account: Account | undefined = session.data
        ? {
              name: session.data.user.name,
              avatar: session.data.user.avatar,
              signingOut,
              onSignOut: () => void signOut(),
              onSignOutEverywhere: () => void signOut(true),
          }
        : undefined
    const servers = session.data ? [...session.data.servers, ...(session.data.memberServers ?? [])] : []
    return (
        <AccountContext.Provider value={account}>
            <div className="shell shell-lobby" data-area="welcome">
                <TopBar />
                <main className="gate-page">
                    {logoutError && (
                        <p className="notice error" role="alert">
                            {logoutError}
                        </p>
                    )}
                    {!token ? (
                        <Gate
                            words={
                                <div className="gate-result" data-tone="problem" role="alert">
                                    <ArtEmblem src="/art/b-25-errors-beacon.webp" motion="swing" size={132} />
                                    <h1>This link does not work</h1>
                                    <p>
                                        For a new one, take your reaction off the rules message in the server and add it
                                        again
                                    </p>
                                </div>
                            }
                        />
                    ) : (
                        <>
                            {session.isPending && (
                                <Gate
                                    words={
                                        <>
                                            <ArtEmblem src="/art/b-60-captcha-puzzle.webp" motion="lift" size={96} />
                                            <h1>{heading}</h1>
                                            <p role="status" aria-live="polite" className="muted">
                                                Checking sign-in…
                                            </p>
                                        </>
                                    }
                                >
                                    <button type="button" className="button" disabled>
                                        Start
                                    </button>
                                </Gate>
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
                                    title="Sign in to get in"
                                    returnTo={"/verify?token=" + token}
                                    authError={onClearAuthError ? (resolvedAuthError ?? null) : resolvedAuthError}
                                />
                            )}
                            {session.data && (
                                <VerificationChallenge
                                    token={token}
                                    userName={session.data.user.name}
                                    serverName={(id) => servers.find((server) => server.id === id)?.name}
                                    onSignOut={signingOut ? undefined : () => void signOut()}
                                    onSessionExpired={handleSessionExpired}
                                />
                            )}
                        </>
                    )}
                </main>
            </div>
        </AccountContext.Provider>
    )
}
export function VerificationChallenge({
    token,
    userName,
    serverName,
    onSignOut,
    onSessionExpired,
}: {
    token: string
    userName: string
    /** The name of a server the signed-in account already sees here, which a newcomer's often is not */
    serverName?: ((serverId: string) => string | undefined) | undefined
    onSignOut?: (() => void) | undefined
    onSessionExpired?: (() => Promise<boolean>) | undefined
}) {
    const [view, setView] = useState<VerificationPageView>(),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(""),
        [failedOperation, setFailedOperation] = useState<"inspect" | "start" | "ride" | null>(null),
        [final, setFinal] = useState("")
    const [turnstileToken, setTurnstileToken] = useState(""),
        [turnstileReset, setTurnstileReset] = useState(0)
    // How far the website's clock is ahead of the one of this device, which can be minutes off
    const clockAhead = useRef(0),
        clock = () => Date.now() + clockAhead.current
    const [now, setNow] = useState(Date.now()),
        [assistanceOpen, setAssistanceOpen] = useState(false),
        reducedMotion = useReducedMotion(),
        [lost, setLost] = useState(false)
    const mountedRef = useRef(true)
    const inFlightRef = useRef(false)
    const seqRef = useRef(0)
    const abortRef = useRef<AbortController | null>(null)
    const prevTokenRef = useRef(token)
    const polls = useRef(0)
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
    async function request(operation: "inspect" | "start", options?: { force?: boolean }) {
        if (!options?.force && (inFlightRef.current || busy)) return
        if (operation === "start" && view?.turnstile && !turnstileToken) return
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
                body: JSON.stringify({
                    operation,
                    linkToken: token,
                    ...(operation === "start"
                        ? { version: MOTION_CAPTCHA_VERSION, ...(turnstileToken ? { turnstileToken } : {}) }
                        : {}),
                }),
            })
            if (!mountedRef.current || seqRef.current !== seq) return
            if (!response.ok) {
                const body = (await response.json().catch(() => ({}))) as {
                    error?: string
                    final?: boolean
                    turnstileSiteKey?: string
                }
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
                // The server may have turned Cloudflare on after this page was read
                const { turnstileSiteKey } = body
                if (turnstileSiteKey) setView((shown) => shown && { ...shown, turnstile: true, turnstileSiteKey })
                if (response.status >= 400 && response.status < 500 && body.error) {
                    setError(body.error)
                    setFailedOperation(operation)
                    return
                }
                throw new Error()
            }
            const next = (await response.json()) as VerificationPageView
            if (!mountedRef.current || seqRef.current !== seq) return
            clockAhead.current = next.now === undefined ? 0 : next.now - Date.now()
            setNow(clock())
            setView(next)
        } catch {
            if (!mountedRef.current || seqRef.current !== seq || controller.signal.aborted) return
            setFailedOperation(operation)
            setError(
                operation === "inspect" && (view?.status === "solved" || view?.status === "redeemed")
                    ? "Your access could not be checked. Try again when the connection is back"
                    : operation === "start"
                      ? "It could not start. Try again, or get help from staff"
                      : "The check could not be loaded. Look at your connection, then try again",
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
    /** One request of a ride. The canvas repeats it when the connection failed */
    const sendRide: SendRide = async (body, signal) => {
        const response = await fetch("/api/verification?ride", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal,
            body: JSON.stringify({ operation: "ride", challengeId: view?.challengeId, ...body }),
        })
        if (response.ok) {
            if (error) setError("")
            if (lost && "from" in body) setLost(false)
            return (await response.json()) as VerificationRide
        }
        const refused = (await response.json().catch(() => ({}))) as { error?: string; final?: boolean }
        if (refused.final && refused.error && mountedRef.current) setFinal(refused.error)
        throw Object.assign(new Error("The ride could not be checked"), { final: refused.final === true })
    }
    useEffect(() => {
        if (prevTokenRef.current !== token) {
            prevTokenRef.current = token
            polls.current = 0
            setAssistanceOpen(false)
            abortRef.current?.abort()
            abortRef.current = null
            seqRef.current++
            inFlightRef.current = false
            setView(undefined)
            setLost(false)
            setBusy(false)
            setError("")
            setFailedOperation(null)
            setFinal("")
            setTurnstileToken("")
            setTurnstileReset((value) => value + 1)
            setNow(clock())
        }
        void request("inspect", { force: true })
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
    // After the last try, how long until the server gives out the next link
    const waits = view?.status === "failed" && view.retryAt ? Math.max(0, Math.ceil((view.retryAt - now) / 1000)) : 0
    const ticking = ((view?.status === "issued" || view?.status === "started") && !expired && !final) || waits > 0
    useEffect(() => {
        if (!ticking) return
        const timer = window.setInterval(() => setNow(clock()), 1000)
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
            const slower = Math.max(0, polls.current - QUICK_POLLS + 1)
            timer = window.setTimeout(
                () => {
                    if (document.hidden) return
                    polls.current++
                    void request("inspect")
                },
                Math.min(30000, POLL_MS * 2 ** slower),
            )
        }
        schedule()
        document.addEventListener("visibilitychange", schedule)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener("visibilitychange", schedule)
        }
    }, [pending, busy, error, token, view])
    const server = view && serverName?.(view.serverId)
    const again = "For a new link, take your reaction off the rules message in the server and add it again"
    const failure = (operation: typeof failedOperation) => (
        <p className="notice error" role="alert">
            <span>{error}</span>
            {operation !== "start" && (
                <button type="button" className="secondary" disabled={busy} onClick={() => request("inspect")}>
                    Try again
                </button>
            )}
        </p>
    )
    /** An end of the check, good or bad. It takes the whole page, since nothing is left to do beside it */
    const result = (
        tone: "good" | "waiting" | "problem",
        art: [file: string, motion: "lift" | "swing" | "spin"],
        title: string,
        text?: ReactNode,
        rest?: ReactNode,
    ) => (
        <>
            <div className="gate-result" data-tone={tone} role={tone === "problem" ? "alert" : "status"}>
                <ArtEmblem src={`/art/${art[0]}.webp`} motion={art[1]} size={148} />
                <h1>{title}</h1>
                {text && <p>{text}</p>}
            </div>
            {rest}
        </>
    )
    // Who wants no motion reads what moves here before the clock starts, with the way around it right beside Start
    const calm = Boolean(reducedMotion) && (!view || view.status === "issued")
    const help =
        !view && !error ? (
            <details
                className="gate-help"
                data-beside={calm || undefined}
                inert
                aria-hidden="true"
                style={{ visibility: "hidden" }}
            >
                <summary>Let the staff decide instead</summary>
            </details>
        ) : (
            view &&
            !solved &&
            !view.deliveryExpired && (
                <details
                    className="gate-help"
                    data-beside={calm || undefined}
                    onToggle={(event) => setAssistanceOpen(event.currentTarget.open)}
                >
                    <summary>Let the staff decide instead</summary>
                    <p>Send this to an administrator of the server</p>
                    <p className="copy-row">
                        <code>
                            {review} {view.challengeId}
                        </code>
                        <CopyButton value={`${review} ${view.challengeId}`} label="review command" />
                    </p>
                    <button type="button" className="secondary" disabled={busy} onClick={() => request("inspect")}>
                        Check again
                    </button>
                </details>
            )
        )
    const who = (
        <p className="gate-who">
            <span>Signed in as {userName}</span>
            {onSignOut && (
                <button type="button" className="quiet" onClick={onSignOut}>
                    Sign out
                </button>
            )}
        </p>
    )
    if (final)
        return (
            <Gate
                words={
                    <>
                        {result("problem", ["b-25-errors-beacon", "swing"], "This did not work", final)}
                        {who}
                    </>
                }
            />
        )
    if (pending)
        return (
            <Gate
                words={
                    <>
                        {result("waiting", ["b-77-afk-mug", "lift"], "You passed", "Your role is on its way")}
                        {error ? (
                            failure(failedOperation)
                        ) : (
                            <button
                                type="button"
                                disabled={busy}
                                className="secondary"
                                onClick={() => request("inspect")}
                            >
                                Check again
                            </button>
                        )}
                    </>
                }
            />
        )
    if (solved)
        return (
            <Gate
                words={
                    view.deliveryOutcome === "failed"
                        ? result(
                              "problem",
                              ["b-39-support-lifebuoy", "spin"],
                              "You passed, but the role is missing",
                              "Ask the server's staff for help",
                          )
                        : result("good", ["b-34-welcome-door", "lift"], server ? `You are in ${server}` : "You are in")
                }
            />
        )
    if (expired)
        return (
            <Gate
                words={
                    <>
                        {view.deliveryExpired
                            ? result(
                                  "problem",
                                  ["b-39-support-lifebuoy", "spin"],
                                  "You passed, but nobody confirmed it",
                                  <>
                                      Send <code>{view.prefix ?? "!"}verify</code> in the server, or ask its staff
                                  </>,
                              )
                            : result("problem", ["b-25-errors-beacon", "swing"], "Time is up", again)}
                        {help}
                    </>
                }
            />
        )
    if (view?.status === "failed")
        return (
            <Gate
                words={
                    <>
                        {result(
                            waits ? "waiting" : "problem",
                            waits ? ["b-77-afk-mug", "lift"] : ["b-25-errors-beacon", "swing"],
                            "No tries left",
                            waits ? (
                                <>
                                    You can try again in{" "}
                                    <strong className="gate-wait">
                                        {Math.floor(waits / 60)}:{String(waits % 60).padStart(2, "0")}
                                    </strong>
                                </>
                            ) : (
                                again
                            ),
                        )}
                        {help}
                    </>
                }
            />
        )
    return (
        <Gate
            words={
                <>
                    {!active && <ArtEmblem src="/art/b-60-captcha-puzzle.webp" motion="lift" size={96} />}
                    <h1>{active ? "Keep the spark inside the moving dots" : heading}</h1>
                    {/* Said before the start, so reading it takes nothing off the time */}
                    {!active && (
                        <>
                            <ol className="gate-steps">
                                <li>
                                    Press Start and take the glowing spark with your mouse, a finger or the arrow keys
                                </li>
                                <li>
                                    The ring of turning dots around it moves away. Follow it, so the spark stays inside
                                </li>
                                <li>Hold on until the spark is full of light, which takes about twelve seconds</li>
                            </ol>
                            <p className="gate-tries">
                                {`${VERIFICATION_ATTEMPTS} tries in ${solveSeconds / 60} minutes, then a break of ${VERIFICATION_RETRY_WAIT / 60000} minutes`}
                            </p>
                        </>
                    )}
                    {!calm && help}
                </>
            }
        >
            {!view && !error && (
                <>
                    <p role="status" className="visually-hidden">
                        Loading your check…
                    </p>
                    <MotionNote source={reducedMotion} />
                    <button type="button" className="button" disabled>
                        Start
                    </button>
                    {calm && help}
                </>
            )}
            {view?.status === "issued" && (
                <>
                    <MotionNote source={reducedMotion} />
                    {view.turnstileSiteKey ? (
                        <Turnstile
                            siteKey={view.turnstileSiteKey}
                            resetKey={turnstileReset}
                            onToken={setTurnstileToken}
                        />
                    ) : (
                        view.turnstile && (
                            <p className="notice error" role="alert">
                                Cloudflare&apos;s part of this check is missing here. Ask the server&apos;s staff to let
                                you in
                            </p>
                        )
                    )}
                    <button
                        type="button"
                        className="button"
                        disabled={busy || Boolean(view.turnstile && !turnstileToken)}
                        onClick={() => request("start")}
                    >
                        {busy ? "Starting…" : "Start"}
                    </button>
                    {calm && help}
                    {error && failure(failedOperation)}
                </>
            )}
            {((!view && !error) || view?.status === "issued") && (
                <aside className="gate-privacy" aria-label="Verification privacy notice">
                    {view?.turnstile && (
                        <>
                            <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noreferrer">
                                Cloudflare Turnstile
                            </a>{" "}
                            checks the browser.{" "}
                        </>
                    )}
                    NeonFlux does not save your IP or track you across servers. Send it <code>!mydata</code> to get or
                    delete your data
                </aside>
            )}
            {active && (
                <>
                    <div className="gate-clock" data-low={remaining <= 15 ? "true" : undefined}>
                        <span
                            className="gate-clock-bar"
                            aria-hidden="true"
                            style={{ scale: `${Math.min(1, remaining / solveSeconds)} 1` }}
                        />
                        <strong role="timer" aria-label={remaining + " seconds remaining"}>
                            {remaining} s
                        </strong>
                        <span>{triesText(view.attemptsRemaining)} left</span>
                    </div>
                    <MotionCanvas
                        motion={view.motion ?? ""}
                        paused={assistanceOpen || busy}
                        send={sendRide}
                        onEnd={(next) => {
                            setNow(clock())
                            setLost(next.status === "started")
                            // The field that waits stays the same for the next try, so it is not sent again
                            setView({ ...next, ...(next.status === "started" ? { motion: view.motion! } : {}) })
                        }}
                        onError={() => {
                            setError("The connection was lost. Take the spark again when it is back")
                            setFailedOperation("ride")
                        }}
                    />
                    <p className="gate-note" role="status">
                        {lost ? "The spark went out. Take it again" : "Take the spark and follow the turning dots"}
                    </p>
                    {error && failure(failedOperation)}
                </>
            )}
            {!view && error && failure(failedOperation)}
        </Gate>
    )
}
