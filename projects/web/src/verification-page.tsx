import { useEffect, useRef, useState } from "react"
import type { VerificationView } from "@neonflux/backend/verification-contracts"
import { VERIFICATION_SOLVE_TTL, type SparkSample } from "@neonflux/contracts/motion-captcha"
import { AmbientLava, MotionToggle, useMotionPreference } from "./ambient-lava"
import { SessionProvider, SignIn, useSession } from "./session"
import { BrandMark } from "./brand-mark"
import { MotionCanvas } from "./motion-canvas"
import { Turnstile } from "./turnstile"

type VerificationPageView = VerificationView & { turnstileSiteKey?: string }
const solveSeconds = VERIFICATION_SOLVE_TTL / 1000
const attemptsText = (count: number) => count + (count === 1 ? " attempt" : " attempts")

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

export function VerificationPage({ token }: { token: string }) {
    return (
        <SessionProvider>
            <VerificationSession token={token} />
        </SessionProvider>
    )
}
function VerificationSession({ token }: { token: string }) {
    const session = useSession()
    const motion = useMotionPreference()
    return (
        <>
            <AmbientLava enabled={motion.enabled} />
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
                    </div>
                </header>
                {!token ? (
                    <section className="panel verification-card">
                        <h1>Server verification</h1>
                        <p className="notice error" role="alert">
                            This verification link is invalid. Return to the server and react to the verification panel
                            for a new link
                        </p>
                    </section>
                ) : (
                    <>
                        {session.isPending && (
                            <section className="panel verification-card loading-panel" aria-busy="true">
                                <p role="status" className="loading-label">
                                    Checking sign-in…
                                </p>
                                <div className="loading-skeleton" aria-hidden="true">
                                    <span className="skeleton-bar wide" />
                                    <span className="skeleton-bar medium" />
                                    <span className="skeleton-bar short" />
                                </div>
                            </section>
                        )}
                        {session.isError && (
                            <p className="notice error" role="alert">
                                <span>Sign-in is temporarily unavailable</span>
                                <button type="button" className="secondary" onClick={() => void session.refetch()}>
                                    Try again
                                </button>
                            </p>
                        )}
                        {session.data === null && <SignIn returnTo={"/verify?token=" + token} />}
                        {session.data && <VerificationChallenge token={token} userName={session.data.user.name} />}
                    </>
                )}
            </main>
        </>
    )
}
export function VerificationChallenge({ token, userName }: { token: string; userName: string }) {
    const [view, setView] = useState<VerificationPageView>(),
        [path, setPath] = useState<SparkSample[]>([]),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(""),
        [final, setFinal] = useState("")
    const [turnstileToken, setTurnstileToken] = useState(""),
        [turnstileReset, setTurnstileReset] = useState(0)
    const [now, setNow] = useState(Date.now()),
        [assistanceOpen, setAssistanceOpen] = useState(false)
    async function request(operation: "inspect" | "start" | "answer", trace = path) {
        if (operation === "start" && !turnstileToken) return
        setBusy(true)
        setError("")
        try {
            const response = await fetch("/api/verification", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    operation === "answer"
                        ? { operation, challengeId: view?.challengeId, path: trace }
                        : { operation, linkToken: token, ...(operation === "start" ? { turnstileToken } : {}) },
                ),
            })
            if (!response.ok) {
                const body = (await response.json().catch(() => ({}))) as { error?: string; final?: boolean }
                if (body.final && body.error) {
                    setFinal(body.error)
                    return
                }
                if (response.status === 429 && body.error) {
                    setError(body.error)
                    return
                }
                throw new Error()
            }
            const next = (await response.json()) as VerificationPageView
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
            setError(
                operation === "start"
                    ? "Verification could not start. Complete the browser check again, then retry or request staff assistance"
                    : "Verification could not complete. " +
                          (trace.length ? "Your path has been kept. " : "") +
                          "Check your account, link and connection, then try again",
            )
        } finally {
            if (operation === "start") {
                setTurnstileToken("")
                setTurnstileReset((value) => value + 1)
            }
            setBusy(false)
        }
    }
    useEffect(() => {
        void request("inspect")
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
        solved = view?.status === "solved" || view?.status === "redeemed"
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
                <div className="loading-block" aria-busy="true">
                    <p role="status" className="loading-label">
                        Loading your verification request…
                    </p>
                    <div className="loading-skeleton" aria-hidden="true">
                        <span className="skeleton-bar wide" />
                        <span className="skeleton-bar medium" />
                        <span className="skeleton-bar short" />
                    </div>
                </div>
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
                        motion is uncomfortable, request staff assistance below
                    </p>
                    <aside className="verification-privacy" aria-label="Verification privacy notice">
                        <p>
                            Verification uses{" "}
                            <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noreferrer">
                                Cloudflare Turnstile
                            </a>{" "}
                            to check a one-time challenge token for this server only. NeonFlux saves no raw IP address
                            and keeps no cross-server profile
                        </p>
                        <p>
                            Prefer human review? Ask server staff to run <code>!verify review</code> in the server. Send{" "}
                            <code>!mydata</code> in a DM to NeonFlux to export or delete your member data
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
                        <button className="verification-action" onClick={() => request("answer")}>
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
                    <h2>Time's up</h2>
                    <p>Return to the server and react to the verification panel for a new link</p>
                </div>
            )}
            {view?.status === "failed" && !final && (
                <div className="verification-result failed" role="alert">
                    <span className="result-mark" aria-hidden="true">
                        ×
                    </span>
                    <h2>No attempts remaining</h2>
                    <p>
                        Return to the server and react to the verification panel for a new link, or request staff
                        assistance below
                    </p>
                </div>
            )}
            {solved && !final && (
                <div
                    className={"verification-result " + (view.deliveryOutcome === "failed" ? "warning" : "success")}
                    role={view.deliveryOutcome === "failed" ? "alert" : "status"}
                >
                    <span className="result-mark" aria-hidden="true">
                        {view.deliveryOutcome === "failed" ? "!" : "✓"}
                    </span>
                    <h2>{view.deliveryOutcome === "failed" ? "Role delivery failed" : "Verification complete"}</h2>
                    <p>
                        {view.deliveryOutcome === "succeeded"
                            ? "Your access role was applied"
                            : view.deliveryOutcome === "failed"
                              ? "The challenge passed, but the role could not be applied. Ask server staff for assistance"
                              : "Challenge accepted. Your access role is pending"}
                    </p>
                </div>
            )}
            {solved && !view.deliveryOutcome && (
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
                    <button type="button" className="secondary" disabled={busy} onClick={() => request("inspect")}>
                        Try again
                    </button>
                </p>
            )}
            <details
                className="verification-assistance"
                onToggle={(event) => setAssistanceOpen(event.currentTarget.open)}
            >
                <summary>Request staff assistance</summary>
                <p>
                    If you cannot use the visual challenge, contact the server's staff through their available support
                    channel. Staff can review your request using their normal moderation process
                </p>
                {view && !solved && !final && (
                    <>
                        <p className="verification-ref-row">
                            <span>
                                Your request reference: <code>{view.challengeId}</code>
                            </span>
                            <CopyButton value={view.challengeId} label="request reference" />
                        </p>
                        <p className="verification-ref-row">
                            <span>
                                If you ask the server's staff for help, give them this reference. The server owner or an
                                Administrator can review it with <code>!verify review {view.challengeId}</code>. The
                                prefix may differ if the server changed it
                            </span>
                            <CopyButton value={`!verify review ${view.challengeId}`} label="review command" />
                        </p>
                    </>
                )}
            </details>
        </section>
    )
}
