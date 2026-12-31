// The dashboard with made-up data, for looking at it without a login or a deployment. demo.mjs serves it
import React, { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { getFunctionName } from "convex/server"
import { ServerDashboard } from "../../src/dashboard"
import { dashboardHref, dashboardLocationFromPath } from "../../src/dashboard-location"
import { SignIn } from "../../src/session"
import { AccountContext, TopBar } from "../../src/shell"
import { VerificationChallenge } from "../../src/verification-page"
import "../../src/app.css"

const { session, serverId, catalog } = window.scenario
const call = async (kind, name, args) => {
    const response = await fetch("/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, name, args }),
    })
    const result = await response.json()
    if (result.error) throw new Error(result.error)
    return result.value
}
const listeners = new Set()
const refresh = () => Promise.all([...listeners].map((update) => update()))
const client = {
    connectionState: () => ({ isWebSocketConnected: true }),
    subscribeToConnectionState: () => () => {},
    watchQuery: (ref, args) => {
        const name = getFunctionName(ref)
        let data, failed
        const read = async () => {
            const now = Date.now()
            if (name === "dashboardCatalog:view")
                return { serverId, state: "done", requestedAt: now, checkedAt: now, expiresAt: now + 120000, catalog }
            if (name === "dashboardPresence:list") return []
            if (name === "setupCheck:view")
                return {
                    serverId,
                    state: "done",
                    requestedAt: now,
                    checkedAt: now,
                    problems: [],
                    report: {
                        commit: "9363a5c",
                        fluxerly: "1017.1.0",
                        node: "26.15.0",
                        startedAt: now - 3 * 86400000,
                        totals: { reconnects: 2, rateLimitWaits: 1, eventsDropped: 0, handlerFailures: 0 },
                        failures: [{ error: "FeedStoreError", status: 503, count: 4, lastAt: now - 11 * 60000 }],
                        fluxer: [{ code: "lifecycle.connectionLost", count: 2, lastAt: now - 9 * 3600000 }],
                    },
                }
            return call("query", name, args)
        }
        return {
            localQueryResult: () => {
                if (failed) throw failed
                return data
            },
            onUpdate: (callback) => {
                const update = async () => {
                    // A page that never had data says why, and one that had keeps it
                    await read().then(
                        (value) => {
                            data = value
                            failed = undefined
                        },
                        (error) => {
                            if (data === undefined) failed = error
                        },
                    )
                    if (listeners.has(update)) callback()
                }
                listeners.add(update)
                void update()
                return () => listeners.delete(update)
            },
        }
    },
    query: (ref, args) => call("query", getFunctionName(ref), args),
    mutation: async (ref, args) => {
        try {
            return await call("mutation", getFunctionName(ref), args)
        } finally {
            await refresh()
        }
    },
    action: async (ref, args) => {
        const result = await call("action", getFunctionName(ref), args)
        await refresh()
        return result
    },
}
// Cloudflare's script needs a network, so a box that agrees after a moment stands in for its widget
if (session.turnstileSiteConfigured)
    window.turnstile = {
        ready: (callback) => callback(),
        render: (container, options) => {
            container.textContent = "Cloudflare would check the browser here"
            container.style.cssText = "display:grid;place-items:center;height:65px;border:1px solid var(--line)"
            setTimeout(() => options.callback("synthetic-token"), 900)
            return "demo"
        },
        reset: () => {},
        remove: () => {},
    }
/** The page a newcomer gets by the private link, with a row below it to play again or to answer as the staff */
function VerifyDemo() {
    const [check, setCheck] = useState(),
        [error, setError] = useState("")
    const ask = (path, body) =>
        fetch(path, { method: "POST", body }).then(async (response) => {
            if (!response.ok) throw new Error(await response.text())
            return response.json()
        })
    const again = () =>
        ask("/verify/new").then(
            (next) => {
                setCheck(next)
                setError("")
            },
            (failure) => setError(String(failure)),
        )
    useEffect(() => void again(), [])
    return (
        <div className="shell shell-lobby" data-area="welcome">
            <TopBar />
            <main className="gate-page">
                {error && <p className="notice error">{error}</p>}
                {check && (
                    <VerificationChallenge
                        key={check.linkToken}
                        token={check.linkToken}
                        userName={session.user.name}
                        serverName={() => session.servers[0].name}
                    />
                )}
            </main>
            <style>{`.demo-row{display:flex;justify-content:center;gap:10px;padding:10px}
@media (min-height:560px){.demo-row{position:fixed;inset:auto 0 0}}`}</style>
            <div className="demo-row">
                <button type="button" className="secondary" onClick={() => void again()}>
                    New check
                </button>
                <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                        ask("/verify/staff", check.challengeId).catch((failure) => setError(String(failure)))
                    }}
                >
                    Let in as staff
                </button>
            </div>
        </div>
    )
}
const root = createRoot(document.getElementById("app"))
const go = (next) => {
    const view = new URLSearchParams(location.search).get("view")
    const query = view === "member" && next.server ? "?view=member" : next.server ? "" : "?view=servers"
    history.pushState(null, "", dashboardHref({ ...next, server: undefined }) + query)
    render()
}
const account = {
    name: session.user.name,
    signingOut: false,
    onSignOut: () => alert("There is no sign-in in this demo"),
}
// Pages outside a managed server: /?view=servers, signin, empty, member or verify
const others = {
    servers: {
        ...session,
        inviteUrl: "https://fluxer.com",
        servers: [
            ...session.servers,
            ...["Pixel Pals", "The Reading Room", "Synthwave Sundays"].map((name, index) => ({
                id: String(index + 2),
                name,
                icon: null,
            })),
        ],
        memberServers: [{ id: "9", name: "Tidepool", icon: null, features: ["rolepicker", "profile"] }],
    },
    empty: { ...session, inviteUrl: "https://fluxer.com", servers: [] },
    member: {
        ...session,
        servers: [],
        memberServers: [{ ...session.servers[0], features: ["rolepicker", "profile", "showcase", "private"] }],
    },
}
const render = () => {
    const view = new URLSearchParams(location.search).get("view")
    const place = dashboardLocationFromPath(location.pathname) ?? {}
    root.render(
        view === "verify" ? (
            <AccountContext.Provider value={account}>
                <VerifyDemo />
            </AccountContext.Provider>
        ) : view === "signin" ? (
            <div className="shell shell-lobby">
                <TopBar />
                <main className="lobby">
                    <SignIn />
                </main>
            </div>
        ) : (
            <AccountContext.Provider value={account}>
                <ServerDashboard
                    key={view}
                    client={client}
                    accessAvailable
                    session={others[view] ?? session}
                    location={
                        view === "servers"
                            ? {}
                            : { ...place, server: serverId, target: location.hash.slice(1) || undefined }
                    }
                    navigate={go}
                />
            </AccountContext.Provider>
        ),
    )
}
addEventListener("popstate", render)
render()
// The demo has no live connection, so it asks again now and then to show what the bot has applied
setInterval(() => void refresh(), 1500)
