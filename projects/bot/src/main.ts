import { runBot } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { createBotOptions } from "./bot.ts"
import { readConfig } from "./config.ts"
import { adoptBackendScope } from "./server-runtime.ts"

// The bot options depend on the backend's scope, so it is adopted before they are built
const program = readConfig(process.env).pipe(
    Effect.flatMap(adoptBackendScope),
    Effect.matchEffect({
        onFailure: (error) =>
            Effect.sync(() => {
                console.error(error.message)
                process.exitCode = 1
            }),
        onSuccess: (config) => {
            const options = createBotOptions(config)
            return runBot({
                ...options,
                // Enable streaming zstd at the real entrypoint until Fluxerly's TestGatewayTransport supports compressed frames
                gateway: { ...options.gateway, compress: "zstd-stream" as const },
            })
        },
    }),
)

await Effect.runPromiseExit(program)
