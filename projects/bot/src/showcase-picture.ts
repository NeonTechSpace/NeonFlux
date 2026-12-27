import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import { AllowedMentions, isThreadChannel, type Client } from "@neontechspace/fluxerly/effect"
import { Data, Effect } from "effect"
import { contained } from "./contained.ts"
import { inputContent } from "./publishing.ts"

// The gallery of a media channel shows only a picture that is attached to a post as a file, and none that an embed links. A showcase names its
// picture by a link that NeonFlux never opens. Fluxer opens it for the embed and keeps a copy, and that copy becomes the file

class PictureError extends Data.TaggedError("PictureError")<{
    readonly reason: "origin" | "transport" | "metadata" | "size"
}> {}
/** A bigger picture stays in the embed */
const PICTURE_BYTES = 8000000
const endings: Readonly<Record<string, string>> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
}
export type LoadPicture = (url: string, init: { signal: AbortSignal; redirect: "error" }) => Promise<Response>

/** Fluxer's copy of a picture, only from its own media address */
const readCopy = (copy: string, mediaEndpoint: string, load: LoadPicture) =>
    Effect.gen(function* () {
        const base = mediaEndpoint.replace(/\/$/, "")
        if (!URL.canParse(copy) || !new URL(copy).href.startsWith(`${base}/external/`))
            return yield* Effect.fail(new PictureError({ reason: "origin" }))
        return yield* Effect.tryPromise({
            try: async (stop) => {
                const response = await load(copy, {
                    redirect: "error",
                    signal: AbortSignal.any([stop, AbortSignal.timeout(15000)]),
                })
                if (!response.ok || !response.body) throw new PictureError({ reason: "transport" })
                const contentType = response.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() ?? "",
                    ending = endings[contentType]
                if (!ending) throw new PictureError({ reason: "metadata" })
                const parts: Uint8Array[] = []
                let size = 0
                for await (const part of response.body) {
                    size += part.length
                    if (size > PICTURE_BYTES) throw new PictureError({ reason: "size" })
                    parts.push(part)
                }
                return { filename: `showcase.${ending}`, contentType, data: new Uint8Array(Buffer.concat(parts)) }
            },
            catch: (error) => (error instanceof PictureError ? error : new PictureError({ reason: "transport" })),
        })
    })

/**
 * Moves the picture of a showcase in a forum or media channel from its embed into a file, after its post was sent or edited. Elsewhere the
 * embed shows it well. It never fails: Whatever goes wrong, the post keeps the picture in its embed
 */
export const attachShowcasePicture = (
    client: Client,
    grant: PublishingGrant,
    posted: { readonly messageId?: string; readonly threadId?: string },
    load: LoadPicture = fetch,
) =>
    contained(
        Effect.gen(function* () {
            const channelId = posted.threadId ?? grant.channelId,
                { messageId } = posted
            if (!messageId) return
            if (!posted.threadId) {
                const channel = yield* client.channels.getOrFetch(channelId, { timeoutMs: 5000 })
                if (!isThreadChannel(channel)) return
            }
            const message = { channelId, id: messageId },
                current = yield* client.messages.fetch(message, { timeoutMs: 5000 })
            const copy = current.embeds.find((embed) => embed.image)?.image?.proxyUrl
            if (!copy) {
                // The showcase lost its picture, so the file of the earlier one goes too
                if (!grant.content.embed?.image && current.attachments.length)
                    yield* client.messages.edit(
                        message,
                        { ...inputContent(grant.content), attachments: [], allowedMentions: AllowedMentions.none },
                        { timeoutMs: 5000 },
                    )
                return
            }
            const { endpoints } = yield* client.instance.resolve({ timeoutMs: 5000 })
            const file = yield* readCopy(copy, endpoints.media, load)
            const { image: _, ...embed } = grant.content.embed!
            yield* client.messages.edit(
                message,
                {
                    ...inputContent({ ...grant.content, embed }),
                    attachments: [file],
                    allowedMentions: AllowedMentions.none,
                },
                { timeoutMs: 30000 },
            )
        }),
        "The picture of a showcase could not be attached to its post",
    )
