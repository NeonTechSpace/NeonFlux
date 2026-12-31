import { AsyncLocalStorage } from "node:async_hooks"
import { ConvexClient, ConvexHttpClient } from "convex/browser"
import { makeFunctionReference, type FunctionReference } from "convex/server"
import { backendOffset } from "./backend-clock.ts"
import type { BackendClient } from "./config.ts"

const requestSignal = new AsyncLocalStorage<AbortSignal>()
const queryRefs = new Map<string, FunctionReference<"query">>()
const mutationRefs = new Map<string, FunctionReference<"mutation">>()

function queryRef(name: string): FunctionReference<"query"> {
    let ref = queryRefs.get(name)
    if (!ref) {
        ref = makeFunctionReference<"query">(name)
        queryRefs.set(name, ref)
    }
    return ref
}

function mutationRef(name: string): FunctionReference<"mutation"> {
    let ref = mutationRefs.get(name)
    if (!ref) {
        ref = makeFunctionReference<"mutation">(name)
        mutationRefs.set(name, ref)
    }
    return ref
}

// The production backend client. One reusable HTTP client carries each call's own abort signal through AsyncLocalStorage
// without reallocating ConvexHttpClient per request. Mutations skip the client's queue so concurrent requests run in
// parallel. Only the work signal subscription uses the WebSocket client
export function convexBackendClient(url: string): BackendClient {
    const http = new ConvexHttpClient(url, {
        logger: false,
        fetch: async (input, init) => {
            const signal = requestSignal.getStore(),
                sentAt = Date.now()
            const answer = await fetch(input, { ...init, ...(signal ? { signal } : {}), redirect: "error" })
            backendOffset.learn(answer.headers.get("date"), sentAt, Date.now())
            return answer
        },
    })
    return {
        query: (name, args, signal) => requestSignal.run(signal, () => http.query(queryRef(name), args)),
        mutation: (name, args, signal) =>
            requestSignal.run(signal, () => http.mutation(mutationRef(name), args, { skipQueue: true })),
        subscribe: (name, args, onValue, onError, onConnectionChange) => {
            const client = new ConvexClient(url, { logger: false, unsavedChangesWarning: false })
            const stop = client.onUpdate(queryRef(name), args, onValue, onError)
            let lastConnected: boolean | undefined
            const report = (connected: boolean) => {
                if (connected !== lastConnected) {
                    lastConnected = connected
                    onConnectionChange?.(connected)
                }
            }
            const stopConnection = onConnectionChange
                ? client.subscribeToConnectionState((state) => report(state.isWebSocketConnected))
                : undefined
            if (onConnectionChange) report(client.connectionState().isWebSocketConnected)
            return () => {
                stopConnection?.()
                stop()
                void client.close()
            }
        },
    }
}
