import { createIsomorphicFn } from "@tanstack/react-start"
import type { SessionBootstrap } from "./dashboard-api"

export const loadSessionBootstrap = createIsomorphicFn()
    .client((): Promise<SessionBootstrap> => Promise.resolve({ status: "unknown" }))
    .server(async (): Promise<SessionBootstrap> => {
        const { appendResponseHeader, getRequest } = await import("@tanstack/react-start/server")
        let request: Request
        try {
            request = getRequest()
        } catch {
            return { status: "unknown" }
        }
        const { peekServerSessionWithCookies } = await import("./server/auth-runtime")
        const { bootstrap, clearCookies } = await peekServerSessionWithCookies(request)
        if (clearCookies?.length) {
            for (const cookie of clearCookies) {
                try {
                    appendResponseHeader("Set-Cookie", cookie)
                } catch {}
            }
        }
        return bootstrap
    })
