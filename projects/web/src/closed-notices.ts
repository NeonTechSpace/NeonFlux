import { useState } from "react"

const KEY = "neonflux:closed-notices",
    KEPT_MS = 2 * 86400000,
    KEPT = 100
function read(): Record<string, number> {
    try {
        const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}")
        const since = Date.now() - KEPT_MS
        return Object.fromEntries(
            Object.entries(stored && typeof stored === "object" ? stored : {}).filter(
                (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > since,
            ),
        )
    } catch {
        return {}
    }
}
/** The results a person closed, by their request's ID. The server lists a result for a day, so this browser remembers a closed one for two */
export function useClosedNotices(): [ReadonlySet<string>, (id: string) => void] {
    const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set(Object.keys(read())))
    return [
        closed,
        (id) => {
            setClosed((current) => new Set(current).add(id))
            try {
                const kept = Object.entries({ ...read(), [id]: Date.now() }).slice(-KEPT)
                window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)))
            } catch {
                // Without storage it stays closed until the page is left
            }
        },
    ]
}
