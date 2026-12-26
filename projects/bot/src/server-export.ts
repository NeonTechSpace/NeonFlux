import {
    appendServerExportPage,
    emptyServerExportFile,
    serverExportRecords,
    type ServerExportFile,
    type ServerExportPage,
} from "@neonflux/contracts/server-export"
import type { BotEventContext, Client } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { BackupPermissionError, readBackupContext } from "./backup-permissions.ts"
import type { BotConfig } from "./config.ts"
import { code, notSetUp, sendCard, type Card } from "./reply-style.ts"
import { serverOption, serverCommands, serverLabel, serverText } from "./server-scope.ts"
import type { ServerExportStore } from "./server-export-store.ts"

/** A large export arrives as several files of at most this size, each a complete file of the same format */
export const SERVER_EXPORT_PART_BYTES = 4 * 1024 * 1024
// The backend accepts owner evidence for a minute, so a long export reads it again before it gets that old
const EVIDENCE_MS = 45000
const helpCard = (config: BotConfig): Card => ({
    title: "Server export",
    description: `${code(`!export${serverOption(config)}`)} sends you this server's NeonFlux data as readable JSON`,
    fields: [
        [
            "What it holds",
            "Settings, leveling profiles, member showcases and profiles, and moderation cases with their corrections and appeals",
        ],
        ["Not a backup", `Other bots can load it. Only what ${code("!backup")} makes restores into NeonFlux`],
        [
            "Who can export",
            "Only the server owner, in a direct message with NeonFlux. The server's audit log records each export",
        ],
    ],
})

// The bytes a value adds to the file, printed with two spaces per level at the depth it sits in the file
function bytes(value: unknown, depth: number) {
    const text = JSON.stringify(value, null, 2)
    return Buffer.byteLength(text) + text.split("\n").length * 2 * depth + 2
}
/** Collects pages into file parts. add answers a full part to send before the page goes into the next one, and finish answers the last part */
export function serverExportParts(serverId: string, exportedAt: number, partBytes = SERVER_EXPORT_PART_BYTES) {
    let file = emptyServerExportFile(serverId, exportedAt, 1),
        size = bytes(file, 0),
        filled = false
    return {
        add(page: ServerExportPage): ServerExportFile | undefined {
            const added = bytes(page.section === "settings" ? page.data : serverExportRecords(page), 2),
                full = filled && size + added > partBytes ? file : undefined
            if (full) {
                file = emptyServerExportFile(serverId, exportedAt, full.part + 1)
                size = bytes(file, 0)
            }
            appendServerExportPage(file, page)
            size += added
            filled = true
            return full
        },
        finish: (): ServerExportFile => ({ ...file, lastPart: true }),
    }
}

// The servers whose export runs, so asking twice does not send every file twice
const runningExports = new WeakMap<Client, Set<string>>()
/** !export in a verified one-to-one DM with the current server owner. Pages are read one at a time and each file part is sent once full */
export function handleServerExportCommand(
    store: ServerExportStore | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const { message, client } = context
        if (message.guildId !== undefined) {
            if (message.guildId === config.serverId)
                yield* context.reply({
                    content: `Use !export${serverOption(config)} in a direct message with NeonFlux. Only the server owner can export the server's data`,
                })
            return
        }
        if (message.author.isBot || message.author.isSystem || message.webhookId) return
        // A member who is not the current owner gets no answer, like !backup. When Fluxer did not say who the owner is, everyone gets the same line
        const owner = yield* readBackupContext(client, config.serverId, message.author.id, message.channelId).pipe(
            Effect.catch((error) => Effect.succeed(error)),
        )
        if (owner instanceof BackupPermissionError) {
            if (owner.reason === "transport")
                yield* context
                    .reply({
                        content:
                            "Fluxer did not confirm who owns the server, so nothing was exported. Try again shortly",
                    })
                    .pipe(Effect.ignore)
            return
        }
        let evidence = owner
        const label = config.scope?.mode === "multi" ? yield* serverLabel(client, config.serverId) : undefined
        const send = (content: string, file?: { name: string; data: string }) =>
            client.messages.send(
                message.channelId,
                {
                    content: label ? serverText(content, label) : content,
                    ...(file
                        ? {
                              attachments: [
                                  {
                                      filename: file.name,
                                      contentType: "application/json",
                                      data: new TextEncoder().encode(file.data),
                                  },
                              ],
                          }
                        : {}),
                },
                // A file has up to 4 MB, like a part of a ticket transcript
                { timeoutMs: file ? 30000 : 5000 },
            )
        if (args.length === 1 && args[0]!.toLowerCase() === "help") {
            yield* sendCard(client, message.channelId, config, helpCard(config))
            return
        }
        if (args.length) {
            yield* send(serverCommands("Use !export to export this server's data, or !export help", config))
            return
        }
        if (!store) {
            yield* send(notSetUp("Server export"))
            return
        }
        let running = runningExports.get(client)
        if (!running) runningExports.set(client, (running = new Set()))
        if (running.has(config.serverId)) {
            yield* send("An export of this server is still running. Its files follow here")
            return
        }
        const exports = running
        exports.add(config.serverId)
        const fresh = Effect.gen(function* () {
            if ((yield* Clock.currentTimeMillis) - evidence.observedAt >= EVIDENCE_MS)
                evidence = yield* readBackupContext(client, config.serverId, message.author.id, message.channelId)
            return evidence
        })
        const run = Effect.gen(function* () {
            yield* store.start({ serverId: config.serverId, context: evidence })
            yield* send("The export has started. Its files follow here")
            const parts = serverExportParts(config.serverId, yield* Clock.currentTimeMillis)
            const deliver = (file: ServerExportFile) =>
                Effect.gen(function* () {
                    // The owner and the private conversation are read again right before private data leaves
                    yield* readBackupContext(client, config.serverId, message.author.id, message.channelId)
                    const single = file.lastPart && file.part === 1
                    yield* send(
                        single
                            ? "This server's NeonFlux data as readable JSON. The export guide in the NeonFlux documentation describes every field"
                            : `Part ${file.part} of this server's NeonFlux data${file.lastPart ? ", the last part" : ". More parts follow"}`,
                        {
                            name: `neonflux-server-export-${config.serverId}${single ? "" : `-part-${file.part}`}.json`,
                            data: JSON.stringify(file, null, 2),
                        },
                    )
                })
            let cursor: string | null = null
            do {
                const page: ServerExportPage = yield* store.page({
                    serverId: config.serverId,
                    context: yield* fresh,
                    cursor,
                })
                const full = parts.add(page)
                if (full) yield* deliver(full)
                cursor = page.cursor
            } while (cursor)
            yield* deliver(parts.finish())
        })
        yield* run.pipe(
            Effect.catch(() =>
                send("The export could not be completed. Check that you still own the server and try again shortly"),
            ),
            Effect.ensuring(Effect.sync(() => exports.delete(config.serverId))),
        )
    })
}
