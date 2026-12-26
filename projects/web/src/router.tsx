import { createRouter } from "@tanstack/react-router"
import { getGlobalStartContext } from "@tanstack/react-start"
import { routeTree } from "./routeTree.gen"
import { parseSearch, stringifySearch } from "./search-params"

/** The secret that lets the scripts of this answer run, see start.ts. A browser and a test have none */
function scriptNonce(): string | undefined {
    try {
        return (getGlobalStartContext() as { scriptNonce?: string } | undefined)?.scriptNonce
    } catch {
        return undefined
    }
}
export function getRouter() {
    const nonce = scriptNonce()
    return createRouter({
        routeTree,
        scrollRestoration: true,
        parseSearch,
        stringifySearch,
        ...(nonce ? { ssr: { nonce } } : {}),
    })
}

declare module "@tanstack/react-router" {
    interface Register {
        router: ReturnType<typeof getRouter>
    }
}
