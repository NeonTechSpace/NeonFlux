import { hasTemporaryDraft } from "./drafts"

const RELOADED_KEY = "neonflux.reloaded",
    RELOAD_AGAIN_MS = 60_000

/**
 * Reloads a tab from before a release, whose code files the release removed. Stored drafts survive that, so nothing is lost. Returns false
 * where a reload would not help or would lose something: The website does not answer, the tab reloaded for this a moment ago, or an edit could
 * not be stored
 */
export async function reloadForRelease(): Promise<boolean> {
    if (hasTemporaryDraft()) return false
    try {
        const last = Number(window.sessionStorage.getItem(RELOADED_KEY))
        if (Date.now() - last < RELOAD_AGAIN_MS) return false
        if (!(await fetch("/favicon.ico", { cache: "no-store" })).ok) return false
        window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()))
    } catch {
        return false
    }
    window.location.reload()
    return true
}
