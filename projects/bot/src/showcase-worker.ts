import { dashboardPage } from "./signalled-worker.ts"
import type { MemberContentContext } from "@neonflux/contracts/member-content"
import { errors, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import { memberName } from "./member-evidence.ts"
import { fixSentence } from "./permission-fix.ts"
import { performPublishingGrant, permissionRefused } from "./publishing.ts"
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
        const ready = yield* store.ready({ serverId })
        for (const job of ready.jobs)
            yield* Effect.gen(function* () {
                if ((yield* Clock.currentTimeMillis) >= job.expiresAt) return
                const member = yield* readMemberContent(client, serverId, job.actorId)
                const started = yield* store.start({ serverId, jobId: job.id, actorId: job.actorId, member })
                if (started.grant) {
                    const result = yield* performGrant(publishing, serverId, member.botId, client, started.grant)
                    // When an edit in a forum or media post changed the title, rename the post best-effort after the starter message updates
                    if (result.outcome === "sent" && started.grant.action === "edit" && started.forumPostTitle)
                        yield* client.threads
                            .edit(started.grant.channelId, { name: started.forumPostTitle }, { timeoutMs: 5000 })
                            .pipe(Effect.catch(() => Effect.void))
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
