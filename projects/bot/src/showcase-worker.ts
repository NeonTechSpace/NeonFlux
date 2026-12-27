import { dashboardPage } from "./signalled-worker.ts"
import type { MemberContentContext } from "@neonflux/contracts/member-content"
import { SHOWCASE_TAGS, type ShowcaseChannel } from "@neonflux/contracts/showcases"
import { ChannelFlags, errors, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import { memberName } from "./member-evidence.ts"
import { fixSentence } from "./permission-fix.ts"
import { performPublishingGrant, permissionRefused } from "./publishing.ts"
import { forumType } from "./publishing-permissions.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import { attachShowcasePicture, type LoadPicture } from "./showcase-picture.ts"
import type { ShowcaseStore } from "./showcase-store.ts"

/** A fresh read of the member who sent a website request, with the name the bot's posts show */
export function readMemberContent(client: Client, serverId: string, userId: string) {
    return readSafetyAuthority(client, serverId, userId).pipe(
        Effect.map((authority): MemberContentContext => ({
            userId,
            userName: memberName(authority.actor),
            roleIds: [...authority.actor.roleIds],
            isBot: authority.actor.isBot,
            timeoutUntil: authority.actor.communicationDisabledUntil ?? null,
            botId: authority.botId,
            joinedAt: authority.actor.joinedAt,
        })),
    )
}
// What the member's request names when the bot could not post or delete in the showcase channel
const postingFix = fixSentence({ permissions: ["ViewChannel", "SendMessages", "EmbedLinks"] })
const deletedPostFix = "Its post in the channel was deleted. Delete the showcase and post it again"

type RemoveShowcaseOutcome = { readonly removed: true } | { readonly removed: false; readonly fix?: string }

// Deleting is safe to repeat, and a post or message that is already gone counts as deleted.
// Deleting a forum or media post thread needs Manage threads, and without it NeonFlux falls back to deleting its own starter message and archiving the post
function removeShowcasePost(
    client: Client,
    remove: { channelId: string; messageId: string; forumPost?: true },
): Effect.Effect<RemoveShowcaseOutcome> {
    if (!remove.forumPost) {
        return client.messages.delete({ channelId: remove.channelId, id: remove.messageId }, { timeoutMs: 5000 }).pipe(
            Effect.as<RemoveShowcaseOutcome>({ removed: true }),
            Effect.catch((error): Effect.Effect<RemoveShowcaseOutcome> =>
                Effect.succeed(
                    errors.isNotFound(error)
                        ? { removed: true }
                        : {
                              removed: false,
                              ...(permissionRefused(error)
                                  ? { fix: fixSentence({ permissions: ["ViewChannel"] }) }
                                  : {}),
                          },
                ),
            ),
        )
    }
    return client.channels.delete(remove.channelId, { timeoutMs: 5000 }).pipe(
        Effect.as<RemoveShowcaseOutcome>({ removed: true }),
        Effect.catch((error): Effect.Effect<RemoveShowcaseOutcome> => {
            if (errors.isNotFound(error)) return Effect.succeed({ removed: true })
            if (!permissionRefused(error)) return Effect.succeed({ removed: false })
            return client.messages
                .delete({ channelId: remove.channelId, id: remove.messageId }, { timeoutMs: 5000 })
                .pipe(
                    Effect.tap(() =>
                        client.threads
                            .edit(remove.channelId, { archived: true }, { timeoutMs: 5000 })
                            .pipe(Effect.catch(() => Effect.void)),
                    ),
                    Effect.as<RemoveShowcaseOutcome>({ removed: true }),
                    Effect.catch((fallbackError): Effect.Effect<RemoveShowcaseOutcome> =>
                        Effect.succeed(
                            errors.isNotFound(fallbackError)
                                ? { removed: true }
                                : {
                                      removed: false,
                                      ...(permissionRefused(fallbackError)
                                          ? { fix: fixSentence({ permissions: ["ViewChannel", "ManageThreads"] }) }
                                          : {}),
                                  },
                        ),
                    ),
                )
        }),
    )
}

/** What members can choose for a showcase in its channel. A tag only staff may set stays out. Undefined when the channel cannot be read now */
const readShowcaseChannel = (client: Client, serverId: string, channelId: string) =>
    client.channels.fetch(channelId, { timeoutMs: 5000 }).pipe(
        Effect.map((channel): ShowcaseChannel | undefined =>
            "guildId" in channel && channel.guildId === serverId
                ? {
                      id: channel.id,
                      forum: forumType(channel.type),
                      tagRequired: "flags" in channel && ((channel.flags ?? 0) & ChannelFlags.RequireTag) !== 0,
                      tags: ("availableTags" in channel ? (channel.availableTags ?? []) : [])
                          .filter((tag) => !tag.moderated)
                          .map(({ id, name }) => ({ id, name })),
                  }
                : undefined,
        ),
        Effect.catch(() => Effect.succeed(undefined)),
    )
/** Renames an edited post and changes its tags in one request, where tags that members cannot choose stay. The showcase counts as changed without it */
function followEdit(
    client: Client,
    threadId: string,
    name: string | undefined,
    tagIds: readonly string[] | undefined,
    offered: ShowcaseChannel | undefined,
) {
    return Effect.gen(function* () {
        let tags: string[] | undefined
        if (tagIds) {
            const post = yield* client.channels.fetch(threadId, { timeoutMs: 5000 }),
                applied = "appliedTagIds" in post ? (post.appliedTagIds ?? []) : []
            tags = [
                ...applied.filter((id) => !offered?.tags.some((tag) => tag.id === id)),
                ...tagIds.filter((id) => offered?.tags.some((tag) => tag.id === id)),
            ].slice(0, SHOWCASE_TAGS)
        }
        if (name || tags)
            yield* client.threads.edit(
                threadId,
                { ...(name ? { name } : {}), ...(tags ? { appliedTagIds: tags } : {}) },
                { timeoutMs: 5000 },
            )
    }).pipe(Effect.catch(() => Effect.void))
}

// Website showcase requests from the dashboard job queue. The bot reads the member fresh, the backend decides with the current settings, access
// lists, limits and automod rules, and the bot sends or edits its message through publishing, which never repeats an unconfirmed send
export function processShowcasePass(
    store: ShowcaseStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    performGrant: typeof performPublishingGrant = performPublishingGrant,
    loadPicture?: LoadPicture,
) {
    return Effect.gen(function* () {
        const ready = yield* store.ready({ serverId, looks: true })
        const channel =
            ready.channelId && ready.jobs.some((job) => job.operation.type !== "delete")
                ? yield* readShowcaseChannel(client, serverId, ready.channelId)
                : undefined
        for (const job of ready.jobs)
            yield* Effect.gen(function* () {
                if ((yield* Clock.currentTimeMillis) >= job.expiresAt) return
                const member = yield* readMemberContent(client, serverId, job.actorId)
                const started = yield* store.start({
                    serverId,
                    jobId: job.id,
                    actorId: job.actorId,
                    member,
                    ...(channel ? { channel } : {}),
                })
                if (started.grant) {
                    const result = yield* performGrant(
                        publishing,
                        serverId,
                        member.botId,
                        client,
                        started.grant,
                        undefined,
                        undefined,
                        undefined,
                        started.tagIds,
                    )
                    // The title and the tags of a forum or media post follow once its first message is updated
                    if (result.outcome === "sent" && started.grant.action === "edit")
                        yield* followEdit(
                            client,
                            started.grant.channelId,
                            started.forumPostTitle,
                            started.tagIds,
                            channel,
                        )
                    const fix = result.missing
                        ? deletedPostFix
                        : result.outcome === "failed" && result.refused
                          ? postingFix
                          : undefined
                    yield* store.complete({ serverId, jobId: job.id, ...(fix ? { fix } : {}) })
                    if (result.outcome === "sent")
                        yield* attachShowcasePicture(client, started.grant, result, loadPicture)
                } else if (started.remove) {
                    const outcome = yield* removeShowcasePost(client, started.remove)
                    yield* store.complete({ serverId, jobId: job.id, ...outcome })
                }
            }).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : store.fail({ serverId, jobId: job.id }).pipe(Effect.catch(() => Effect.void)),
                ),
            )
        return dashboardPage(ready.jobs)
    })
}
