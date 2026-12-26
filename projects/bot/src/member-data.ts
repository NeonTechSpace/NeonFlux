import type {
    MemberDataCursor,
    MemberDataDeletePage,
    MemberDataExportPage,
    MemberDataFeatureCount,
    MemberDataServerCursor,
    MemberDataServerPage,
} from "@neonflux/contracts/member-data"
import type { BotEventContext } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { memberDataHelp, parseMemberDataCommand } from "./member-data-command.ts"
import type { MemberDataStore } from "./member-data-store.ts"
import { verifyPrivateAuthor } from "./safety-permissions.ts"
import { levelingForgets } from "./leveling.ts"
import { readNativeMember } from "./member-evidence.ts"
import { code, commandHelp, notSetUp, renderEmbeds, replyText, type Card } from "./reply-style.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"

// One request reads or deletes at most this many pages, so a member with a lot of data continues with another request.
// An export searches for servers in at most SERVER_CALLS calls of up to 200 index reads each
const EXPORT_PAGES = 50,
    SERVER_CALLS = 20,
    DELETE_CALLS = 20,
    EXPORT_TARGET_BYTES = 3 * 1024 * 1024
const SECURITY_NOTE =
    "Security records, such as short-lived spam windows, watchlist entries (up to 365 days) and verification links, expire on their own schedule and are not listed"

// The listing counts at most 50 rows of a kind, so an incomplete listing says "or more" on every total, and on a kind whose count
// reached 50
const capped = (count: number, complete: boolean) => !complete && count >= 50
const records = (features: readonly MemberDataFeatureCount[], complete: boolean) => {
    const total = features.reduce((sum, item) => sum + item.count, 0),
        more = !complete
    return `${total}${more ? " or more" : ""} record${total === 1 && !more ? "" : "s"}`
}
const MYDATA_PAGE = 10
// Keep only positions and summary counts in memory. A fresh list starts a new numbering and invalidates any preview.
type Numbering = {
    servers: { serverId: string; total: string }[]
    complete: boolean
    next?: number
    preview?: { serverId: string; cursor: MemberDataCursor | null; part: number }
}
type ExportPosition = {
    part: number
    seen: Set<string>
    pending: string[]
    search: MemberDataServerCursor | null
    cursor: MemberDataCursor | null
}
const resume = <T>(key: string) => {
    const saved = nextPosition<{ until: number; value: T }>(key)
    if (saved && saved.until > Date.now()) return saved.value
    rememberPosition(key, undefined)
    return undefined
}
const save = (key: string, value: Numbering | ExportPosition) =>
    rememberPosition(key, { value, until: Date.now() + 15 * 60_000 })
// This conversation covers every server, so no one server's reply style applies and the list uses the default embed

/** !mydata in a verified one-to-one conversation with the bot. Lists, exports or deletes what NeonFlux stores about the author */
export function handleMemberDataCommand(store: MemberDataStore | undefined, context: BotEventContext<"messageCreate">) {
    const { message, client } = context,
        userId = message.author.id
    const respond = (content: string) => replyText(context, content)
    const card = (value: Card) =>
        Effect.forEach(renderEmbeds(value), (body) => context.reply(body), {
            discard: true,
        })
    return Effect.gen(function* () {
        // Only the author's own private conversation may read or delete their data
        if (
            !(yield* verifyPrivateAuthor(client, message.channelId, userId).pipe(
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
            ))
        )
            return
        if (!store) {
            yield* respond(notSetUp("Member data requests"))
            return
        }
        const command = parseMemberDataCommand(message.content)
        if ("error" in command) {
            yield* respond(command.error)
            return
        }
        if (command.type === "help") {
            yield* card(commandHelp("!", "mydata", memberDataHelp))
            return
        }
        // A list numbers the servers it shows. !mydata <number> and !mydata delete <number> use the numbering of the last list shown here
        const numbersKey = pageKey("", message, "mydata", "numbers"),
            numbering = resume<Numbering>(numbersKey)
        const serverName = (serverId: string) =>
            client.guilds.get(serverId).pipe(Effect.map((guild) => guild?.name || "Unknown server"))
        if (command.type === "list") {
            const start = command.next ? numbering?.next : 0
            if (start === undefined) {
                yield* respond(noNextPage("!mydata"))
                return
            }
            const snapshot: Numbering = command.next
                ? numbering!
                : yield* store.list({ userId }).pipe(
                      Effect.map((list) => ({
                          complete: list.complete,
                          servers: list.servers.map(({ serverId, features }) => ({
                              serverId,
                              total: records(features, list.complete),
                          })),
                      })),
                  )
            const shown = snapshot.servers.slice(start, start + MYDATA_PAGE)
            const next = start + MYDATA_PAGE < snapshot.servers.length ? start + MYDATA_PAGE : undefined
            if (!shown.length) {
                rememberPosition(numbersKey, undefined)
                yield* card({
                    title: "Your NeonFlux data",
                    description: "NeonFlux stores nothing about you",
                    footer: SECURITY_NOTE,
                })
                return
            }
            const names = yield* Effect.forEach(shown, (server) => serverName(server.serverId))
            yield* card({
                title: "Your NeonFlux data",
                description: shown
                    .map((server, index) => `${start + index + 1}. **${names[index]}**: ${server.total}`)
                    .join("\n"),
                fields: next === undefined ? [] : [["Next", code("!mydata next")]],
                note: `${code("!mydata <number>")} shows one server and how to delete there. ${code("!mydata export")} sends a copy${snapshot.complete ? "" : ". Counts stop at 50 items per feature, so totals can be low and some servers may be missing. Exporting checks every server"}`,
                footer: SECURITY_NOTE,
            })
            if (next === undefined) delete snapshot.next
            else snapshot.next = next
            save(numbersKey, snapshot)
            return
        }
        if (command.type === "export") {
            const key = pageKey("", message, "mydata", "export", command.serverId),
                start = command.serverId ? `!mydata export ${command.serverId}` : "!mydata export",
                previous = command.next ? resume<ExportPosition>(key) : undefined
            if (command.next && !previous) {
                yield* respond(`No export part is waiting. Send ${code(start)} to start again`)
                return
            }
            // Work on a copy. Only a successful attachment send advances the saved search and record cursors.
            const seen = new Set(previous?.seen),
                pending = previous ? [...previous.pending] : command.serverId ? [command.serverId] : [],
                part = previous?.part ?? 1
            let search = previous?.search ?? null,
                cursor = previous?.cursor ?? null
            if (!command.serverId && !pending.length) {
                let calls = 0
                do {
                    const page: MemberDataServerPage = yield* store.servers({ userId, cursor: search })
                    for (const id of page.serverIds) {
                        if (seen.has(id)) continue
                        seen.add(id)
                        pending.push(id)
                    }
                    search = page.cursor
                } while (search && ++calls < SERVER_CALLS)
                pending.sort((a, b) => a.localeCompare(b))
            }
            const servers: Array<{ serverId: string; records: MemberDataExportPage["records"]; partial?: true }> = []
            let pages = 0,
                exported = 0,
                index = 0,
                bytes = 0
            // Leave room for the last page and file metadata inside the 4 MiB target used for server exports.
            const hasRoom = () => pages < EXPORT_PAGES && bytes < EXPORT_TARGET_BYTES
            while (index < pending.length && hasRoom()) {
                const serverId = pending[index]!,
                    records: MemberDataExportPage["records"] = []
                do {
                    const page: MemberDataExportPage = yield* store.export({ userId, serverId, cursor })
                    pages++
                    bytes += Buffer.byteLength(JSON.stringify(page.records))
                    records.push(...page.records)
                    cursor = page.cursor
                } while (cursor && hasRoom())
                exported += records.length
                servers.push(cursor ? { serverId, records, partial: true } : { serverId, records })
                if (!cursor) index++
            }
            const remaining = pending.slice(index),
                notExported = remaining.slice(cursor ? 1 : 0),
                more = !!(search || remaining.length),
                file = JSON.stringify({
                    userId,
                    exportedAt: new Date().toISOString(),
                    part,
                    complete: !more,
                    servers,
                    ...(notExported.length ? { notExported } : {}),
                })
            const summary = `Part ${part} of your NeonFlux data (${exported} ${exported === 1 ? "record" : "records"})`
            const delivered = yield* client.messages
                .send(
                    message.channelId,
                    {
                        content: more
                            ? `${summary}. ${search ? "More servers are still being searched, so continue" : "Continue"} within 15 minutes with ${code(`${start} next`)}`
                            : part > 1
                              ? `${summary}. That was the last part, so keep all ${part} files`
                              : "Your NeonFlux data. It holds what NeonFlux stores under your user ID in each server",
                        attachments: [
                            {
                                filename: more || part > 1 ? `neonflux-my-data-${part}.json` : "neonflux-my-data.json",
                                contentType: "application/json",
                                data: new TextEncoder().encode(file),
                            },
                        ],
                    },
                    { timeoutMs: 30000 },
                )
                .pipe(
                    Effect.as(true),
                    Effect.catch(() => Effect.succeed(false)),
                )
            if (!delivered) {
                yield* respond(
                    `Delivery of part ${part} could not be confirmed. If it is missing, repeat ${code(command.next ? start + " next" : start)}`,
                )
                return
            }
            if (more) save(key, { part: part + 1, seen, pending: remaining, search, cursor })
            else rememberPosition(key, undefined)
            return
        }
        // A server ID needs no list. Its counts come from a list of that server alone
        const serverId = "serverId" in command ? command.serverId : numbering?.servers[command.number - 1]?.serverId,
            chosen = "serverId" in command ? command.serverId : command.number
        if (!serverId) {
            yield* respond(
                numbering
                    ? `Your last list has no server ${chosen}. Send !mydata to see it again`
                    : "Send !mydata first, then pick a server by its number",
            )
            return
        }
        // Someone who left holds nothing there any more, so what stays only while they are a member may go too
        const left = yield* readNativeMember(client, serverId, userId).pipe(
            Effect.map((read) => (read.member ? {} : { left: true as const })),
            Effect.catch(() => Effect.succeed({})),
        )
        if (command.type === "show" || !command.confirm) {
            const list = yield* store.list({ userId, serverId, ...left }),
                server = list.servers.find((item) => item.serverId === serverId)
            // The name is read only once the author has data there, so an ID never reveals another server's name
            if (!server) {
                yield* respond("NeonFlux stores nothing about you in that server that it can list")
                return
            }
            const where = `**${yield* serverName(serverId)}**`
            const removable = server.features.filter((item) => !item.kept),
                kept = server.features.filter((item) => item.kept)
            const count = (item: MemberDataFeatureCount) =>
                `${item.count}${capped(item.count, list.complete) ? " or more" : ""}`
            if (command.type === "show") {
                yield* card({
                    title: "Your NeonFlux data",
                    description: `${where}: ${records(server.features, list.complete)}`,
                    fields: [
                        ...(removable.length
                            ? [
                                  [
                                      "Deleting removes",
                                      removable.map((item) => `${item.feature} (${count(item)})`).join(", "),
                                  ] as const,
                              ]
                            : []),
                        ...(kept.length
                            ? [
                                  [
                                      "Kept",
                                      kept.map((item) => `${item.feature} (${count(item)}): ${item.kept}`).join("\n"),
                                  ] as const,
                              ]
                            : []),
                    ],
                    ...(removable.length
                        ? {
                              note: `${code(`!mydata delete ${chosen}`)} shows what deleting removes, then asks you to confirm`,
                          }
                        : {}),
                    footer: SECURITY_NOTE,
                })
                return
            }
            // A confirmation deletes only the server whose deletion was previewed last, and only while no newer list renumbered the servers
            yield* card({
                title: "Delete your data",
                description: `In ${where}. This cannot be undone`,
                fields: [
                    ["Goes", removable.map((item) => `- ${item.feature}`).join("\n") || "Nothing that may be deleted"],
                    ...(kept.length
                        ? [["Stays", kept.map((item) => `- ${item.feature}: ${item.kept}`).join("\n")] as const]
                        : []),
                    [
                        "May stay for now",
                        "Items in use, such as a greeting being sent or an open suggestion. The reply after deleting names them",
                    ],
                    ["Confirm", code(`!mydata delete ${chosen} confirm`)],
                ],
            })
            save(numbersKey, {
                ...(numbering ?? { servers: [], complete: true }),
                preview: { serverId, cursor: null, part: 1 },
            })
            return
        }
        if (numbering?.preview?.serverId !== serverId) {
            yield* respond(`Send ${code(`!mydata delete ${chosen}`)} first to see what it deletes`)
            return
        }
        const where = `**${yield* serverName(serverId)}**`
        const deleted = new Map<string, number>(),
            kept = new Map<string, { count: number; reason: string }>()
        const { part } = numbering.preview
        let cursor = numbering.preview.cursor,
            calls = 0
        do {
            const page: MemberDataDeletePage | undefined = yield* store
                .delete({
                    userId,
                    userName: message.author.username,
                    serverId,
                    cursor,
                    ...left,
                })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!page) {
                if (calls === 0) {
                    yield* respond(
                        `Deletion could not be confirmed. Retry with ${code(`!mydata delete ${chosen} confirm`)}`,
                    )
                    return
                }
                // Report the pages that did commit and offer the same continuation as a bounded stop.
                break
            }
            calls++
            for (const item of page.deleted) deleted.set(item.feature, (deleted.get(item.feature) ?? 0) + item.count)
            for (const item of page.kept)
                kept.set(item.feature, {
                    count: (kept.get(item.feature)?.count ?? 0) + item.count,
                    reason: item.reason,
                })
            cursor = page.cursor
            // A successful deletion page is already committed, even if a later page or the reply fails.
            if (cursor) numbering.preview = { serverId, cursor, part }
            else delete numbering.preview
            save(numbersKey, numbering)
        } while (cursor && calls < DELETE_CALLS)
        if (numbering.preview) numbering.preview.part++
        // The deleted XP profile no longer holds the member's last earning time, so the bot's wait for it goes too
        levelingForgets.get(serverId)?.(userId)
        yield* card({
            title: cursor
                ? `Deleting your data, part ${part}`
                : deleted.size || part > 1
                  ? "Your data is deleted"
                  : "Nothing was deleted",
            description: `In ${where}`,
            fields: [
                ...(deleted.size
                    ? [["Deleted", [...deleted].map(([name, count]) => `- ${name}: ${count}`).join("\n")] as const]
                    : []),
                ...(kept.size
                    ? [
                          [
                              "Kept",
                              [...kept].map(([name, item]) => `- ${name}: ${item.count}. ${item.reason}`).join("\n"),
                          ] as const,
                      ]
                    : []),
                ...(deleted.size
                    ? [
                          [
                              "What the server sees",
                              "Managers read in their audit log that you deleted data and from which features, never the data itself",
                          ] as const,
                      ]
                    : []),
                ...(cursor ? [["Continue within 15 minutes", code(`!mydata delete ${chosen} confirm`)] as const] : []),
            ],
        })
    }).pipe(
        Effect.catchTag("MemberDataStoreError", () =>
            respond("Your data could not be read or deleted right now. Try again shortly"),
        ),
        Effect.asVoid,
    )
}
