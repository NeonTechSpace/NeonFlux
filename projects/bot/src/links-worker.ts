import type { LinkPreviewSettings } from "@neonflux/contracts/link-previews"
import {
    ignoreNotFound,
    isThreadChannel,
    MessageFlags,
    notFoundToUndefined,
    permissionBits,
    type Client,
    type Message,
} from "@neontechspace/fluxerly/effect"
import { Clock, Context, Effect, Scope, Semaphore } from "effect"
import { readChannelParent } from "./channel-parents.ts"
import { contained, forkContained, warnFailure } from "./contained.ts"
import type { LinkPreviewStore } from "./links-store.ts"
import { NO_MENTIONS } from "./reply-style.ts"
import { channelPermissionInput, readSafetyAuthority } from "./safety-permissions.ts"
import { embedOf, findSocialLinks, LINKS_PER_MESSAGE, previewUrl, usefulEmbed } from "./social-links.ts"

/** How long Fluxer gets to add its own preview before a link counts as one without */
export const linkPreviewWaitMs = 5000
const loadRetryMs = 60000,
    // Answers remembered, so deleting a message deletes its answer. A restart forgets them
    keptAnswers = 2000,
    // A server gets this many answers at once and then 30 a minute, so a flood of links does not fill the bot's Fluxer limit
    burst = 20,
    perMinute = 30

export type LinkPreviewRuntime = ReturnType<typeof createLinkPreviewRuntime>
/** Each running server's link previews, so a dashboard change reaches them */
export const linkPreviewRuntimes = new Map<string, LinkPreviewRuntime>()

/**
 * Link previews of one server. The settings are read once at the first link of a platform and then kept, so messages cost no backend
 * call, and a server that shares no such links costs none at all. A link waits for Fluxer's own preview, and only one that shows nothing
 * of the post is answered, once per message. Edits are never answered
 */
export function createLinkPreviewRuntime(store: LinkPreviewStore, serverId: string) {
    let settings: LinkPreviewSettings | undefined,
        lastLoadAt = Number.NEGATIVE_INFINITY,
        client: Client | undefined,
        scope: Scope.Scope | undefined,
        services: Context.Context<never> | undefined,
        tokens = burst,
        refilledAt = 0
    const loading = Semaphore.makeUnsafe(1),
        waiting = new Set<string>(),
        answers = new Map<string, { channelId: string; id: string }>()

    const load = Effect.gen(function* () {
        // A link that arrived during the read finds its answer here
        if (settings) return settings
        const now = yield* Clock.currentTimeMillis
        if (now - lastLoadAt < loadRetryMs) return undefined
        lastLoadAt = now
        return yield* store.get({ serverId }).pipe(
            Effect.map((result) => (settings = result.settings)),
            Effect.catch((error) =>
                warnFailure(
                    "Link preview settings could not be read. Links wait a minute for the next try",
                    error,
                ).pipe(Effect.as(undefined)),
            ),
        )
    }).pipe((work) => loading.withPermit(work))
    const admitted = Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
            tokens = Math.min(burst, tokens + ((now - refilledAt) * perMinute) / 60000)
            refilledAt = now
            if (tokens < 1) return false
            tokens--
            return true
        }),
    )
    const deleteAnswer = (native: Client, answer: { channelId: string; id: string }) =>
        contained(
            native.messages.delete(answer, { timeoutMs: 5000 }).pipe(ignoreNotFound()),
            "A link preview could not be deleted with its message",
        )

    const answer = (native: Client, posted: Message) =>
        Effect.gen(function* () {
            yield* Effect.sleep(`${linkPreviewWaitMs} millis`)
            if (!waiting.has(posted.id)) return
            // The message as it is now, with the previews Fluxer added since. A deleted one gets no answer
            const message = yield* native.messages
                .fetch({ id: posted.id, channelId: posted.channelId }, { timeoutMs: 5000 })
                .pipe(notFoundToUndefined("message"))
            const current = settings
            if (!message || !current?.enabled || ((message.flags ?? 0) & MessageFlags.SuppressEmbeds) !== 0) return
            const { links, only } = findSocialLinks(message.content),
                embeds = message.embeds ?? []
            const shown = links.filter((link) =>
                embeds.some((embed) => embedOf(embed, link, links.length) && usefulEmbed(embed)),
            )
            const missing = links
                .filter((link) => !shown.includes(link) && previewUrl(link, current.hosts))
                .slice(0, LINKS_PER_MESSAGE)
            if (!missing.length || !(yield* admitted)) return
            const authority = yield* readSafetyAuthority(native, serverId, posted.author.id, {
                channelId: posted.channelId,
                cached: true,
            })
            const bits = (member: typeof authority.actor) =>
                native.permissions.calculate({
                    guild: authority.guild,
                    member,
                    roles: authority.roles,
                    ...channelPermissionInput(authority),
                })
            const bot = bits(authority.bot),
                send = isThreadChannel(authority.channel) ? "SendMessagesInThreads" : "SendMessages"
            // A member who may not show previews here gets none through NeonFlux either
            if (
                !permissionBits.has(bits(authority.actor), "EmbedLinks") ||
                !(["ViewChannel", "ReadMessageHistory", "EmbedLinks", send] as const).every((name) =>
                    permissionBits.has(bot, name),
                )
            )
                return
            if (!waiting.has(posted.id)) return
            const sent = yield* native.messages.reply(
                { id: posted.id, channelId: posted.channelId },
                {
                    content: missing.map((link) => previewUrl(link, current.hosts)).join("\n"),
                    allowedMentions: NO_MENTIONS,
                },
                { timeoutMs: 5000 },
            )
            const reply = { channelId: posted.channelId, id: sent.id }
            // The message was deleted while the answer went out
            if (!waiting.has(posted.id)) return yield* deleteAnswer(native, reply)
            answers.set(posted.id, reply)
            if (answers.size > keptAnswers) answers.delete(answers.keys().next().value!)
            // Hiding previews hides all of a message's, so it needs every link answered and an embed that shows nothing
            if (only && embeds.length && missing.length === links.length && permissionBits.has(bot, "ManageMessages"))
                yield* native.messages
                    .edit(
                        { id: posted.id, channelId: posted.channelId },
                        { flags: MessageFlags.SuppressEmbeds },
                        { timeoutMs: 5000 },
                    )
                    .pipe(ignoreNotFound())
        }).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(posted.id))))

    const runtime = {
        serverId,
        start: (native: Client) =>
            Effect.gen(function* () {
                client = native
                scope = yield* Effect.scope
                services = yield* Effect.context<never>()
                refilledAt = yield* Clock.currentTimeMillis
                linkPreviewRuntimes.set(serverId, runtime)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        if (linkPreviewRuntimes.get(serverId) === runtime) linkPreviewRuntimes.delete(serverId)
                    }),
                )
            }),
        /** A member's new message. Everything past the text search runs beside the message handler */
        message: (message: Message) =>
            Effect.suspend(() => {
                if (!client || (settings && !settings.enabled) || !findSocialLinks(message.content).links.length)
                    return Effect.void
                const native = client
                waiting.add(message.id)
                return forkContained(
                    Effect.gen(function* () {
                        const current = yield* load
                        const parentId =
                            current?.enabled && current.ignoredChannelIds.length
                                ? yield* readChannelParent(native, message.channelId)
                                : undefined
                        if (
                            !current?.enabled ||
                            current.ignoredChannelIds.some((id) => id === message.channelId || id === parentId)
                        )
                            return
                        yield* answer(native, message)
                    }).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(message.id)))),
                    "A link preview could not be posted",
                    scope,
                    services,
                )
            }),
        /** Deleted messages take their answers with them, and one still waiting gets none */
        messagesDeleted: (ids: readonly string[]) =>
            Effect.suspend(() => {
                const gone = ids.flatMap((id) => {
                    waiting.delete(id)
                    const known = answers.get(id)
                    answers.delete(id)
                    return known ? [known] : []
                })
                if (!gone.length || !client) return Effect.void
                const native = client
                return Effect.forEach(
                    gone,
                    (known) =>
                        forkContained(
                            deleteAnswer(native, known),
                            "A link preview could not be deleted with its message",
                            scope,
                            services,
                        ),
                    { discard: true },
                )
            }),
        /** Settings a command just saved */
        saved: (value: LinkPreviewSettings) => Effect.sync(() => void (settings = value)),
        /** The next link reads the settings again, after a change made on the dashboard */
        reload: () =>
            Effect.sync(() => {
                settings = undefined
                lastLoadAt = Number.NEGATIVE_INFINITY
            }),
    }
    return runtime
}
