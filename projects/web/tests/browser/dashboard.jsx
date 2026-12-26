import React from "react"
import { createRoot } from "react-dom/client"
import { getFunctionName } from "convex/server"
import { ServerDashboard } from "../../src/dashboard"
import "../../src/app.css"

const { session, channelId, serverId } = window.scenario
const listeners = new Set()
const refresh = () => Promise.all([...listeners].map((fn) => fn()))
const client = {
    connectionState: () => ({ isWebSocketConnected: true }),
    subscribeToConnectionState: () => () => {},
    watchQuery: (ref, args) => {
        const name = getFunctionName(ref)
        let data
        const read = async () => {
            if (name === "dashboardCatalog:view") {
                const now = Date.now()
                return {
                    serverId,
                    state: "done",
                    requestedAt: now,
                    checkedAt: now,
                    expiresAt: now + 120000,
                    catalog: { serverId, channels: [{ id: channelId, name: "announcements", type: 0 }], roles: [] },
                }
            }
            if (name === "dashboardPresence:list") return []
            if (name === "setupCheck:view")
                return { serverId, state: "done", requestedAt: Date.now(), checkedAt: Date.now(), problems: [] }
            return window.callBackend("query", name, args)
        }
        return {
            localQueryResult: () => data,
            onUpdate: (callback) => {
                const update = async () => {
                    data = await read()
                    if (listeners.has(update)) callback()
                }
                listeners.add(update)
                void update()
                return () => listeners.delete(update)
            },
        }
    },
    query: (ref, args) => window.callBackend("query", getFunctionName(ref), args),
    action: async (ref, args) => {
        const result = await window.callBackend("action", getFunctionName(ref), args)
        await refresh()
        return result
    },
    mutation: async () => null,
}
const root = createRoot(document.getElementById("app"))
window.refreshView = refresh
window.openView = (section) =>
    root.render(
        <div className="app">
            <main className="app-main">
                <ServerDashboard
                    client={client}
                    accessAvailable
                    session={session}
                    key={section}
                    location={{ server: serverId, section }}
                    navigate={(next) => window.openView(next.section)}
                />
            </main>
        </div>,
    )
/** The pages of a member who manages nothing here */
window.openMember = (section) =>
    root.render(
        <div className="app">
            <main className="app-main">
                <ServerDashboard
                    client={client}
                    accessAvailable
                    session={{
                        ...session,
                        servers: [],
                        memberServers: [{ ...session.servers[0], features: ["rolepicker", "profile", "showcase"] }],
                    }}
                    key={`member-${section}`}
                    location={{ server: serverId, section }}
                    navigate={(next) => window.openMember(next.section)}
                />
            </main>
        </div>,
    )
window.openView("mcp")
