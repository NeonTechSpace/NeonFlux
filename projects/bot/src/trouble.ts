import { Clock, Context, Effect, Logger, References } from "effect"
import { REPORT_KINDS, type BotFailure, type FluxerWarning } from "@neonflux/contracts/setup"

/** Counts what went wrong by kind and forgets the kind that has been quiet the longest once there are too many */
function createTally<Facts extends object>() {
    const kinds = new Map<string, Facts & { count: number; lastAt: number }>()
    return {
        note(facts: Facts, lastAt: number) {
            const key = JSON.stringify(facts),
                count = (kinds.get(key)?.count ?? 0) + 1
            kinds.delete(key)
            if (kinds.size >= REPORT_KINDS) kinds.delete(kinds.keys().next().value!)
            kinds.set(key, { ...facts, count, lastAt })
        },
        /** The latest kind first */
        list: () => [...kinds.values()].reverse(),
    }
}

/**
 * The failures of one server's work since the bot started, for the problem report. The registry gives each server its own around its
 * setup, which starts its workers, and around its events, so a server never counts another one's
 */
export const createServerTrouble = () => createTally<Omit<BotFailure, "count" | "lastAt">>()
export const ServerTrouble = Context.Reference<ReturnType<typeof createServerTrouble> | undefined>(
    "neonflux/ServerTrouble",
    { defaultValue: () => undefined },
)

/** Counts a failure for the server whose work it ended. summary is causeSummary's, whose values are fixed names and an HTTP status */
export const noteTrouble = (summary: Readonly<Record<string, string | number | boolean>>) =>
    Effect.gen(function* () {
        const trouble = yield* ServerTrouble
        if (!trouble) return
        const facts = Object.fromEntries(
            Object.entries(summary)
                .filter(([, value]) => value !== false)
                .map(([key, value]) => [key.replace("cause.", ""), value]),
        ) as unknown as Omit<BotFailure, "count" | "lastAt">
        trouble.note(facts, yield* Clock.currentTimeMillis)
    })

const fluxer = createTally<Omit<FluxerWarning, "count" | "lastAt">>()
let version = "unknown"
/** What Fluxerly logged about itself since the bot started. Its warnings, such as a lost connection, concern the whole bot, not one server */
export const fluxerly = () => ({ version, warnings: fluxer.list() })

/** Reads Fluxerly's version and counts its warnings by the code of their record, beside whatever else writes the log */
export const watchFluxerly = Logger.layer(
    [
        Logger.make(({ logLevel, fiber, date }) => {
            const annotations = fiber.getRef(References.CurrentLogAnnotations),
                code = annotations["fluxerly.code"]
            if (typeof code !== "string") return
            if (code === "lifecycle.starting") version = String(annotations["fluxerly.version"])
            if (logLevel === "Warn" || logLevel === "Error" || logLevel === "Fatal")
                fluxer.note({ code }, date.getTime())
        }),
    ],
    { mergeWithExisting: true },
)
