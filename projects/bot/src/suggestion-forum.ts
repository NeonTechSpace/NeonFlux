import { cutText, hasText, visibleText } from "@neonflux/contracts/common"
import type { SuggestionsWorkRow } from "@neonflux/contracts/suggestions"
import {
    ChannelType,
    errors,
    format,
    isThreadChannel,
    type Client,
    type GuildChannel,
    type GuildForumChannel,
    type GuildMediaChannel,
    type ThreadCreateEvent,
} from "@neontechspace/fluxerly/effect"
import { Clock, Data, Effect } from "effect"
import { refusedReason } from "./backend-http.ts"
import { contained } from "./contained.ts"
import { isConfined } from "./jail-memory.ts"
import { nativeFix, sentenceList } from "./permission-fix.ts"
import { ComposerPermissionError, forumType } from "./publishing-permissions.ts"
import { panelIndexTtlMs } from "./role-panel-index.ts"
import { SafetyPermissionError } from "./safety-permissions.ts"
import { suggestionStateNames } from "./suggestion-command.ts"
import { readSuggestionParticipant, SuggestionsPermissionError } from "./suggestion-permissions.ts"
import { SuggestionsStoreError, type SuggestionsStore } from "./suggestion-store.ts"

// A suggestion in a forum or media channel either starts as NeonFlux's own post (via !suggest submit, with the card as
// its first message) or lives in a member's post (with NeonFlux's live vote card posted as a reply inside it), with one
// status tag that follows its state. The tags are ordinary tags, so NeonFlux applies them to its own posts without
// Manage threads and to members' posts with Manage threads. Tags use the names cards show
const statusNames = Object.values(suggestionStateNames)
/** Fluxer allows 20 tags per forum, and 5 on one post */
const FORUM_TAGS = 20,
    POST_TAGS = 5

/** The bot cannot add or apply a status tag. fix is the sentence that says what to change, and cause the Fluxer failure behind it */
export class SuggestionTagError extends Data.TaggedError("SuggestionTagError")<{
    readonly fix: string
    readonly cause?: unknown
}> {}

type Forum = GuildForumChannel | GuildMediaChannel
export const isForum = (channel: GuildChannel | undefined): channel is Forum => !!channel && forumType(channel.type)
const tagId = (forum: Forum, name: string) =>
    forum.availableTags?.find((tag) => tag.name.toLowerCase() === name.toLowerCase())?.id

/** The forum's tag ID for each named status, adding the tags it lacks while the forum has room. Fails with the fix when NeonFlux cannot */
export function ensureSuggestionTags(client: Client, forum: Forum, names: readonly string[] = statusNames) {
    return Effect.gen(function* () {
        let current = forum
        const missing = names.filter((name) => !tagId(current, name))
        const yourself = `or add the tags ${sentenceList(missing)} to ${format.channelMention(forum.id)} yourself`
        const excess = (current.availableTags?.length ?? 0) + missing.length - FORUM_TAGS
        if (excess > 0)
            return yield* Effect.fail(
                new SuggestionTagError({
                    fix: `Remove ${excess} ${excess === 1 ? "tag" : "tags"} from ${format.channelMention(forum.id)} so NeonFlux can add its status tags, ${yourself}`,
                }),
            )
        for (const name of missing) {
            const updated = yield* client.channels.createForumTag(forum.id, { name }, { timeoutMs: 5000 }).pipe(
                Effect.mapError(
                    (error) =>
                        new SuggestionTagError({
                            fix: `${nativeFix(error, forum.id) ?? `Grant Manage channels to the NeonFlux role and allow it in ${format.channelMention(forum.id)}`}, ${yourself}`,
                            cause: error,
                        }),
                ),
            )
            current = updated
        }
        const ids = new Map(names.map((name) => [name, tagId(current, name)]))
        if ([...ids.values()].some((id) => !id))
            return yield* Effect.fail(
                new SuggestionTagError({
                    fix: `Add the tags ${sentenceList(missing)} to ${format.channelMention(forum.id)}`,
                }),
            )
        // Only members who can manage threads may apply a moderated tag, and a refused post would leave its outcome unknown
        const moderated = names.filter((name) =>
            current.availableTags?.some((tag) => tag.id === ids.get(name) && tag.moderated),
        )
        if (moderated.length)
            return yield* Effect.fail(
                new SuggestionTagError({
                    fix: `Turn off moderation for the tags ${sentenceList(moderated)} in ${format.channelMention(forum.id)}`,
                }),
            )
        return ids as Map<string, string>
    })
}

/** The destination as a forum, from the bot's copy or one channel read, or undefined for any other channel */
export function readSuggestionForum(client: Client, channelId: string) {
    return client.channels.get(channelId).pipe(
        Effect.flatMap((known) =>
            known ? Effect.succeed(known) : client.channels.fetch(channelId, { timeoutMs: 5000 }),
        ),
        Effect.map((channel) => (isForum(channel) ? channel : undefined)),
    )
}

/**
 * Prepare a forum card before it is published: The tags a new post starts with, or for an existing post its status tag, set
 * together with reopening an archived post. Other tags on the post stay. A text channel needs nothing
 */
export function prepareSuggestionPost(client: Client, card: SuggestionsWorkRow) {
    return Effect.gen(function* () {
        const forum = yield* readSuggestionForum(client, card.channelId)
        if (!forum) return undefined
        const ids = yield* ensureSuggestionTags(client, forum, [suggestionStateNames[card.suggestionState]])
        const wanted = ids.get(suggestionStateNames[card.suggestionState])!
        if (!card.threadId) return [wanted]
        const thread = yield* client.channels.fetch(card.threadId, { timeoutMs: 5000 })
        if (!isThreadChannel(thread) || thread.parentId !== forum.id)
            return yield* Effect.fail(
                new SuggestionTagError({
                    fix: `Suggestion #${card.suggestionNo}'s post is no longer in ${format.channelMention(forum.id)}`,
                }),
            )
        const status = new Set([
            wanted,
            ...statusNames.map((name) => tagId(forum, name)).filter((id) => id !== undefined),
        ])
        const applied = "appliedTagIds" in thread ? (thread.appliedTagIds ?? []) : []
        const tags = [wanted, ...applied.filter((id) => !status.has(id))].slice(0, POST_TAGS)
        const changed = tags.length !== applied.length || tags.some((id) => !applied.includes(id))
        if (changed || thread.archived)
            yield* client.threads
                .edit(
                    thread.id,
                    { ...(thread.archived ? { archived: false } : {}), ...(changed ? { appliedTagIds: tags } : {}) },
                    { timeoutMs: 5000 },
                )
                .pipe(
                    Effect.mapError(
                        (error) =>
                            new SuggestionTagError({
                                fix:
                                    nativeFix(error, forum.id) ??
                                    `Let NeonFlux change the tags of its posts in ${format.channelMention(forum.id)}`,
                                cause: error,
                            }),
                    ),
                )
        return undefined
    })
}

// Each server's learned suggestion destination, kept as long as the card index so threads outside the configured forum cost
// no backend read. Settings changes in chat, the dashboard or a backup restore forget or update it
type SuggestionDestination = { enabled: boolean; channelId?: string }
type DestinationCache = { value?: SuggestionDestination; learnedAt: number; generation: number }
const destinations = new WeakMap<Client, Map<string, DestinationCache>>()

function destinationCache(client: Client, serverId: string) {
    let servers = destinations.get(client)
    if (!servers) destinations.set(client, (servers = new Map()))
    let entry = servers.get(serverId)
    if (!entry) servers.set(serverId, (entry = { learnedAt: 0, generation: 0 }))
    return entry
}

/** Forgets the learned suggestions channel, so the next new forum post reads settings again */
export function forgetSuggestionDestination(client: Client, serverId: string) {
    const entry = destinationCache(client, serverId)
    delete entry.value
    entry.generation++
}

/** Stores the current suggestions destination in memory after a settings change */
export function rememberSuggestionDestination(
    client: Client,
    serverId: string,
    settings: Pick<SuggestionDestination, "enabled" | "channelId">,
) {
    return Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
            const entry = destinationCache(client, serverId)
            entry.value = {
                enabled: settings.enabled,
                ...(settings.channelId ? { channelId: settings.channelId } : {}),
            }
            entry.learnedAt = now
            entry.generation++
        }),
    )
}

function readDestination(store: SuggestionsStore, client: Client, serverId: string) {
    return Effect.gen(function* () {
        const entry = destinationCache(client, serverId),
            now = yield* Clock.currentTimeMillis
        if (entry.value && now - entry.learnedAt < panelIndexTtlMs) return entry.value
        const started = entry.generation
        const found = yield* store.work({ serverId, operation: { type: "destination" } })
        if (found.type !== "destination") return undefined
        const value: SuggestionDestination = {
            enabled: found.enabled,
            ...(found.channelId ? { channelId: found.channelId } : {}),
        }
        if (started === entry.generation) {
            entry.value = value
            entry.learnedAt = yield* Clock.currentTimeMillis
        }
        return value
    })
}

function threadTimestamp(createdAt: string) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt)) return undefined
    const time = Date.parse(createdAt)
    return Number.isSafeInteger(time) && time >= 0 ? time : undefined
}

function readStarterMessage(client: Client, event: ThreadCreateEvent) {
    return client.messages.fetch({ channelId: event.id, id: event.id }, { timeoutMs: 5000 }).pipe(
        Effect.catch((error) =>
            errors.isNotFound(error)
                ? client.messages.fetchHistory(event.id, { limit: 5 }, { timeoutMs: 5000 }).pipe(
                      Effect.map((messages) => messages.find((m) => m.id === event.id) ?? messages.at(-1)),
                      Effect.catch(() => Effect.succeed(undefined)),
                  )
                : Effect.succeed(undefined),
        ),
    )
}

/** Combines a forum post's title and starter message into suggestion text of at most 2000 characters, or undefined when empty */
export function suggestionForumPostText(title: string, body?: string) {
    const cleanTitle = visibleText(title)
    const cleanBody = body ? visibleText(body) : ""
    const combined = !cleanTitle
        ? cleanBody
        : !cleanBody || cleanBody.toLowerCase() === cleanTitle.toLowerCase()
          ? cleanTitle
          : `${cleanTitle}\n\n${cleanBody}`
    const trimmed = cutText(combined, 2000).trim()
    return hasText(trimmed) ? trimmed : undefined
}

export interface SuggestionForumIntakeOptions {
    readonly worker?: { readonly notify: () => Effect.Effect<void, unknown> } | undefined
    readonly allowed?: Effect.Effect<boolean> | undefined
}

/**
 * Registers a human member's newly created post in a configured forum or media suggestion channel as a suggestion bound
 * to that post. The suggestions worker then applies the Under review status tag and posts NeonFlux's live vote card as
 * a reply inside the post. Posts in other channels, bot or webhook posts and disallowed members are ignored cleanly
 */
export function handleSuggestionForumThreadCreate(
    store: SuggestionsStore,
    serverId: string,
    client: Client,
    event: ThreadCreateEvent,
    options: SuggestionForumIntakeOptions = {},
) {
    const work = Effect.gen(function* () {
        if (!event.isNewlyCreated || event.guildId !== serverId || event.type !== ChannelType.PublicThread) return
        if (isConfined(serverId, event.ownerId)) return
        const self = yield* client.users.getSelf()
        if (self?.id === event.ownerId) return
        // Threads in cached non-forum channels exit before reading backend settings
        const cachedParent = yield* client.channels.get(event.parentId)
        if (cachedParent && !isForum(cachedParent)) return
        if (options.allowed && !(yield* options.allowed)) return
        const destination = yield* readDestination(store, client, serverId)
        if (!destination?.enabled || destination.channelId !== event.parentId) return
        const forum =
            cachedParent && isForum(cachedParent) ? cachedParent : yield* readSuggestionForum(client, event.parentId)
        if (!forum) return
        const createdAt = threadTimestamp(event.createdAt)
        if (createdAt === undefined) return
        const participant = yield* readSuggestionParticipant(client, serverId, event.ownerId, forum.id).pipe(
            Effect.map((context) => ({ ok: true as const, context })),
            Effect.catch((error) =>
                error instanceof SuggestionsPermissionError ||
                error instanceof ComposerPermissionError ||
                (error instanceof SafetyPermissionError && (error.notFound === true || error.status === 403))
                    ? Effect.succeed({ ok: false as const })
                    : Effect.fail(error),
            ),
        )
        if (!participant.ok) return
        const starter = yield* readStarterMessage(client, event)
        if (starter && (starter.webhookId || starter.author.isBot)) return
        const text = suggestionForumPostText(
            event.name,
            starter && starter.author.id === event.ownerId ? starter.content : undefined,
        )
        if (!text) return
        const submitted = yield* store
            .member({
                serverId,
                context: participant.context,
                messageId: event.id,
                createdAt,
                operation: { type: "submit", text, threadId: event.id },
            })
            .pipe(
                Effect.catch((error) => {
                    if (
                        error instanceof SuggestionsStoreError &&
                        (error.status === 403 || error.status === 409 || error.status === 429)
                    ) {
                        if (error.status === 403 && refusedReason(error)?.includes("Suggestions are off"))
                            forgetSuggestionDestination(client, serverId)
                        return Effect.succeed(undefined)
                    }
                    return Effect.fail(error)
                }),
            )
        if (submitted && !submitted.duplicate && options.worker) yield* options.worker.notify()
    })
    return contained(work, "A new forum post could not be registered as a suggestion")
}
