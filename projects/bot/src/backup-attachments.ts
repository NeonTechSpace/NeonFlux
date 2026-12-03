import type { Client, Message } from "@neontechspace/fluxerly/effect"
import { BACKUP_RESTORE_LIMITS } from "@neonflux/contracts/backup"
import { Data, Effect } from "effect"
import { backupPartLimit } from "./backup-crypto.ts"
import { readBackupContext } from "./backup-permissions.ts"
import { serverText } from "./server-scope.ts"

export class BackupAttachmentError extends Data.TaggedError("BackupAttachmentError")<{
    readonly reason: "identity" | "metadata" | "origin" | "size" | "transport"
}> {}
export interface BackupAttachmentInvocation {
    readonly serverId: string
    readonly message: Message
}
/** How long one part may take to download, which fetches a 4 MiB part over a slow link */
const PART_DOWNLOAD_MS = 30000
const apiVersionPrefix = /^\/v[0-9]+(?=\/)/u
const apiAttachmentPath = /^\/channels\/([0-9]{1,20})\/attachments\/([0-9]{1,20})\/([^/]+)$/u
const encodedSeparator = /%(?:2e|2f|5c)/iu

function hasUnsafeRawPath(rawUrl: string): boolean {
    const schemeSep = rawUrl.indexOf("://")
    if (schemeSep < 0) return true
    const afterScheme = rawUrl.slice(schemeSep + 3).split(/[?#]/, 1)[0]!
    if (afterScheme.includes("\\")) return true
    const slash = afterScheme.indexOf("/")
    if (slash < 0) return true
    const rawPath = afterScheme.slice(slash)
    return /(?:^|\/)\.\.?(?:\/|$)/.test(rawPath) || encodedSeparator.test(rawPath)
}

function sameTrustedHttpsOrigin(url: URL, base: URL): boolean {
    return (
        base.protocol === "https:" &&
        base.username === "" &&
        base.password === "" &&
        url.protocol === "https:" &&
        url.origin === base.origin &&
        url.username === "" &&
        url.password === "" &&
        url.hash === ""
    )
}

function safeAttachmentFilename(raw: string, expected: string): boolean {
    if (encodedSeparator.test(raw)) return false
    try {
        const decoded = decodeURIComponent(raw)
        return (
            decoded === expected &&
            decoded.length > 0 &&
            decoded !== "." &&
            decoded !== ".." &&
            !decoded.includes("/") &&
            !decoded.includes("\\") &&
            !decoded.includes("\0")
        )
    } catch {
        return false
    }
}

function matchesMediaAttachmentUrl(
    url: URL,
    mediaEndpoint: string,
    channelId: string,
    attachmentId: string,
    filename: string,
): boolean {
    const base = new URL(mediaEndpoint)
    if (!sameTrustedHttpsOrigin(url, base)) return false
    const basePath = base.pathname === "/" ? "" : base.pathname.replace(/\/$/, "")
    const prefix = `${basePath}/attachments/`
    if (!url.pathname.startsWith(prefix)) return false
    const tail = url.pathname.slice(prefix.length).split("/")
    return (
        tail.length === 3 &&
        tail[0] === channelId &&
        tail[1] === attachmentId &&
        safeAttachmentFilename(tail[2]!, filename)
    )
}

function matchesProxiedApiAttachmentUrl(
    url: URL,
    apiPublicEndpoint: string,
    channelId: string,
    attachmentId: string,
    filename: string,
): boolean {
    const base = new URL(apiPublicEndpoint)
    if (!sameTrustedHttpsOrigin(url, base)) return false
    const basePath = base.pathname === "/" ? "" : base.pathname.replace(/\/$/, "")
    if (!url.pathname.startsWith(`${basePath}/`)) return false
    const remainder = url.pathname.slice(basePath.length).replace(apiVersionPrefix, "")
    const match = apiAttachmentPath.exec(remainder)
    return (
        match !== null &&
        match[1] === channelId &&
        match[2] === attachmentId &&
        safeAttachmentFilename(match[3]!, filename)
    )
}
/**
 * Every part of an archive, attached to one DM message the owner sent: at most 10 files, each named and typed as NeonFlux sends a part. The
 * message is read again, and its attachments must be the ones it had. The parts come back in the message's order, and the archive puts them
 * in their own
 */
export function downloadBackupAttachments(client: Client, invocation: BackupAttachmentInvocation) {
    return Effect.gen(function* () {
        const message = invocation.message
        if (
            message.guildId !== undefined ||
            message.attachments.length < 1 ||
            message.attachments.length > BACKUP_RESTORE_LIMITS.parts
        )
            return yield* Effect.fail(new BackupAttachmentError({ reason: "identity" }))
        yield* readBackupContext(client, invocation.serverId, message.author.id, message.channelId)
        const current = yield* client.messages.fetch(
            { channelId: message.channelId, id: message.id },
            { timeoutMs: 5000 },
        )
        if (
            current.id !== message.id ||
            current.channelId !== message.channelId ||
            current.guildId !== undefined ||
            current.author.id !== message.author.id ||
            current.author.isBot ||
            current.author.isSystem ||
            current.webhookId ||
            current.attachments.length !== message.attachments.length
        )
            return yield* Effect.fail(new BackupAttachmentError({ reason: "identity" }))
        const instance = yield* client.instance.resolve({ timeoutMs: 5000 })
        for (const [i, attachment] of current.attachments.entries()) {
            const original = message.attachments[i]!
            if (
                attachment.id !== original.id ||
                attachment.filename !== original.filename ||
                attachment.size !== original.size ||
                attachment.contentType !== original.contentType
            )
                return yield* Effect.fail(new BackupAttachmentError({ reason: "identity" }))
            if (
                !/^neonflux-backup-[a-zA-Z0-9_-]{1,128}\.nfb$/.test(attachment.filename) ||
                attachment.contentType !== "application/octet-stream" ||
                !Number.isSafeInteger(attachment.size) ||
                attachment.size < 1 ||
                attachment.size > backupPartLimit ||
                attachment.expired === true
            )
                return yield* Effect.fail(new BackupAttachmentError({ reason: "metadata" }))
            yield* Effect.try({
                try: () => {
                    const rawUrl = attachment.url ?? ""
                    if (hasUnsafeRawPath(rawUrl)) throw new Error()
                    const url = new URL(rawUrl)
                    const allowed =
                        matchesMediaAttachmentUrl(
                            url,
                            instance.endpoints.media,
                            message.channelId,
                            attachment.id,
                            attachment.filename,
                        ) ||
                        (instance.proxyAttachmentsThroughApi &&
                            matchesProxiedApiAttachmentUrl(
                                url,
                                instance.endpoints.apiPublic,
                                message.channelId,
                                attachment.id,
                                attachment.filename,
                            ))
                    if (!allowed) throw new Error()
                },
                catch: () => new BackupAttachmentError({ reason: "origin" }),
            })
        }
        const parts: Uint8Array[] = []
        for (const attachment of current.attachments) {
            // Refreshing a URL would not establish access. Recheck the owner and private audience before each part instead
            yield* readBackupContext(client, invocation.serverId, message.author.id, message.channelId)
            const bytes = yield* client.attachments.download(attachment, {
                maxBytes: backupPartLimit,
                timeoutMs: PART_DOWNLOAD_MS,
            })
            if (bytes.length !== attachment.size)
                return yield* Effect.fail(new BackupAttachmentError({ reason: "size" }))
            parts.push(bytes)
        }
        return parts
    }).pipe(
        Effect.mapError((error) =>
            error instanceof BackupAttachmentError ? error : new BackupAttachmentError({ reason: "transport" }),
        ),
    )
}
const keep = "Keep this file and the bot's backup key somewhere safe offline. Fluxer may not keep attachments forever"
/** The text and file name of one part, numbered when an archive has more than one, such as neonflux-backup-<id>-1of3.nfb */
export function backupPartMessage(backupId: string, partNo: number, partCount: number) {
    return partCount === 1
        ? { content: `Your encrypted backup. ${keep}`, filename: `neonflux-backup-${backupId}.nfb` }
        : {
              content: `Your encrypted backup, part ${partNo} of ${partCount}. Keep every part and the bot's backup key somewhere safe offline. Fluxer may not keep attachments forever. To restore, attach every part to one message`,
              filename: `neonflux-backup-${backupId}-${partNo}of${partCount}.nfb`,
          }
}
/** SDK byte upload, one DM message per part. check reads the private Owner evidence again right before each message */
export function uploadBackupAttachments<E>(
    client: Client,
    privateChannelId: string,
    parts: readonly Uint8Array[],
    backupId: string,
    check: Effect.Effect<unknown, E>,
    label?: string,
) {
    return Effect.gen(function* () {
        if (!parts.length || parts.some((bytes) => bytes.length < 1 || bytes.length > backupPartLimit))
            return yield* Effect.fail(new BackupAttachmentError({ reason: "size" }))
        for (const [i, data] of parts.entries()) {
            const { content, filename } = backupPartMessage(backupId, i + 1, parts.length)
            yield* check
            yield* client.messages
                .send(
                    privateChannelId,
                    {
                        content: label ? serverText(content, label) : content,
                        attachments: [{ filename, contentType: "application/octet-stream", data }],
                    },
                    { timeoutMs: 30000 },
                )
                .pipe(Effect.mapError(() => new BackupAttachmentError({ reason: "transport" })))
        }
    })
}
