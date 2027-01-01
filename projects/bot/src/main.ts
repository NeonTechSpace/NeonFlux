import { runBot } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { backendOffset, onBackendTime } from "./backend-clock.ts"
import { createBotOptions } from "./bot.ts"
import { readConfig } from "./config.ts"
import { adoptBackendScope } from "./server-runtime.ts"
import { watchFluxerly } from "./trouble.ts"

// The bot options depend on the backend's scope, so it is adopted before they are built
const program = readConfig(process.env).pipe(
    Effect.flatMap(adoptBackendScope),
    Effect.tap(() => {
        const seconds = Math.round(Math.abs(backendOffset.current()) / 1000)
        return seconds
            ? Effect.logWarning(
                  `The clock of this computer is about ${seconds} ${seconds === 1 ? "second" : "seconds"} ${backendOffset.current() < 0 ? "ahead of" : "behind"} the database. NeonFlux uses the time of the database instead`,
              )
            : Effect.void
    }),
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
                // Streaming zstd runs on node:zlib's threadpool, so Effect's synchronous TestClock.adjust advances past
                // gateway heartbeat timeouts before compressed ACKs return. Enable it here for the real runtime
                gateway: { ...options.gateway, compress: "zstd-stream" as const },
                // The log holds no message text and no names, and a crash file could keep an error's own words on disk
                logging: { crashFile: false },
            })
        },
    }),
)

await Effect.runPromiseExit(onBackendTime(program).pipe(Effect.provide(watchFluxerly)))
