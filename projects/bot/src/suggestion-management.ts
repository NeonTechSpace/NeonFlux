import type { PublishingPost } from "@neonflux/contracts/publishing-base"
import type {
    SuggestionsDefinition,
    SuggestionsQueryRequest,
    SuggestionsMemberRequest,
    SuggestionsManageOperation,
    SuggestionsPostBinding,
} from "@neonflux/contracts/suggestions"
import { AllowedMentions, errors, format, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Exit } from "effect"
import type { BotConfig } from "./config.ts"
import {
    suggestionCritical,
    suggestionHelp,
    suggestionPublic,
    suggestionStateNames,
    type SuggestionCommand,
} from "./suggestion-command.ts"
import { refusedReason } from "./backend-http.ts"
import { SuggestionsStoreError, type SuggestionsStore } from "./suggestion-store.ts"
import {
    readSuggestionCardContext,
    readSuggestionParticipant,
    readSuggestionDestination,
} from "./suggestion-permissions.ts"
import { SuggestionsHandlingError } from "./suggestions.ts"
import {
    forgetSuggestionCard,
    forgetSuggestionCards,
    knowsSuggestionCard,
    recountSuggestion,
    type SuggestionRecountPosition,
} from "./suggestion-reactions.ts"
import { ensureSuggestionTags, readSuggestionForum, rememberSuggestionDestination } from "./suggestion-forum.ts"
import { readChannelParent, readCommandChannel } from "./channel-parents.ts"
import { publishingMessageContent } from "./publishing-content.ts"
import { verifyPublishingMessage } from "./publishing-permissions.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import { sourceTimestamp } from "./responses.ts"
import { ago, clip, code, onOff, replyCard, replyText, type Card } from "./reply-style.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { serverLabel } from "./server-scope.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"

const votes = (s: SuggestionsDefinition) => `${s.up} up, ${s.down} down`
/** Where the public card stands, in words. A forum destination gives each suggestion its own post. Only the card's own post says why it waits */
const cardStatus = (s: SuggestionsDefinition, prefix: string, post?: PublishingPost | null) => {
    const where = format.channelMention(s.threadId ?? s.channelId)
    return s.forgetting
        ? "Being removed"
        : s.cardGone
          ? `Deleted${s.postNo === undefined ? "" : `. Post it again with ${code(`${prefix}suggest replace ${s.suggestionNo} confirm`)}`}`
          : s.cardState === "blocked"
            ? post === undefined
                ? `Not up to date in ${where}. Staff see why with ${code(`${prefix}suggest publication ${s.suggestionNo}`)}`
                : post?.outcome === "uncertain"
                  ? "Waits until its post is checked"
                  : `Could not be posted in ${where}. NeonFlux needs View channel, Send messages, Embed links and Read message history there and tries again on its own`
            : s.cardState === "current" && !s.cardStale
              ? `Up to date in ${where}`
              : `Updating in ${where}`
}
export const suggestionCard = (s: SuggestionsDefinition, prefix: string, post?: PublishingPost | null): Card => ({
    title: `Suggestion #${s.suggestionNo}`,
    description: s.text,
    fields: [
        ["Status", suggestionStateNames[s.state]],
        ["Author", format.userMention(s.authorId)],
        ["Votes", votes(s)],
        ...(s.reason ? [["Reason", s.reason] as const] : []),
        ...(s.statusBy
            ? [
                  [
                      "Changed",
                      `By ${format.userMention(s.statusBy)}${s.statusAt !== undefined ? ` ${ago(s.statusAt)}` : ""}`,
                  ] as const,
              ]
            : []),
        ["Card", cardStatus(s, prefix, post)],
    ],
})
const postStatus = (post: PublishingPost, s: SuggestionsDefinition, prefix: string) =>
    s.cardGone
        ? "Its message is gone"
        : post.outcome === "sent"
          ? `Posted in ${format.channelMention(post.channelId)}`
          : post.outcome === "pending"
            ? `Sending to ${format.channelMention(post.channelId)}`
            : post.outcome === "failed"
              ? `Could not be posted in ${format.channelMention(post.channelId)}. Run ${code(`${prefix}recovery`)} for the fix`
              : `Not confirmed yet, and NeonFlux does not resend it on its own. ${
                    post.messageId
                        ? `Run ${code(`${prefix}suggest reconcile ${s.suggestionNo} confirm`)}, or ${code(`${prefix}suggest replace ${s.suggestionNo} confirm`)} if the message is gone`
                        : `The message is unknown, so check ${format.channelMention(post.channelId)}`
                }`
export function handleSuggestionCommand(
    store: SuggestionsStore,
    config: BotConfig,
    command: SuggestionCommand | { error: string },
    context: BotEventContext<"messageCreate">,
    worker?: { notify: () => Effect.Effect<void, unknown> },
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, content),
        card = (value: Card) => replyCard(context, config.serverId, value)
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId) return
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* reply(withPrefix(suggestionHelp, prefix))
            return
        }
        // A command in any post of a forum destination counts as in the forum
        const here = yield* readCommandChannel(client, message.channelId)
        const fresh = (channelId = here) =>
            readSuggestionParticipant(
                client,
                serverId,
                message.author.id,
                channelId,
                !suggestionPublic(command),
                suggestionCritical(command),
            )
        const query = (operation: SuggestionsQueryRequest["operation"]) =>
            fresh().pipe(Effect.flatMap((context) => store.query({ serverId, context, operation })))
        // Chat changes apply to the current revision, read right before the write, so the last of two changes wins
        const settingsRevision = query({ type: "settings" }).pipe(
            Effect.flatMap((found) =>
                found.type === "settings"
                    ? Effect.succeed(found.settings.revision)
                    : Effect.fail(new SuggestionsHandlingError({ stage: "response" })),
            ),
        )
        const suggestionRevision = (type: "show" | "publication", suggestionNo: number) =>
            query({ type, suggestionNo }).pipe(
                Effect.flatMap((found) =>
                    "suggestion" in found
                        ? Effect.succeed(found.suggestion.revision)
                        : Effect.fail(new SuggestionsHandlingError({ stage: "response" })),
                ),
            )
        if (
            command.type === "show" ||
            command.type === "mine" ||
            command.type === "list" ||
            command.type === "settings" ||
            command.type === "publication"
        ) {
            const list =
                    command.type === "list" ? `${prefix}suggest list${command.state ? ` ${command.state}` : ""}` : "",
                key = pageKey(serverId, message, "suggest", "list", command.type === "list" ? command.state : undefined)
            const before = command.type === "list" && command.next ? nextPosition<number>(key) : undefined
            if (command.type === "list" && command.next && before === undefined) {
                yield* reply(noNextPage(list))
                return
            }
            const operation: SuggestionsQueryRequest["operation"] =
                command.type === "list"
                    ? {
                          type: "list",
                          ...(command.state ? { state: command.state } : {}),
                          ...(before ? { beforeSuggestionNo: before } : {}),
                      }
                    : command
            const found = yield* query(operation)
            if (
                ("suggestion" in found && found.suggestion.channelId !== here) ||
                (found.type === "suggestions" && found.suggestions.some((s) => s.channelId !== here))
            )
                return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
            if (found.type === "settings") {
                const s = found.settings
                yield* card({
                    title: "Suggestions",
                    fields: [
                        ["Status", onOff(s.enabled)],
                        [
                            "Channel",
                            s.channelId
                                ? format.channelMention(s.channelId)
                                : `Not set. Run ${code(`${prefix}suggest configure #channel`)}`,
                        ],
                        ["Suggestions", String(s.suggestions)],
                        ...(s.dirty ? [["Cards updating", String(s.dirty)] as const] : []),
                        ...(s.blocked
                            ? [
                                  [
                                      "Cards that could not be posted",
                                      `${s.blocked}. Check each with ${code(`${prefix}suggest publication <number>`)}`,
                                  ] as const,
                              ]
                            : []),
                    ],
                })
            } else if (found.type === "suggestions") {
                rememberPosition(key, found.nextBeforeSuggestionNo)
                yield* card({
                    title:
                        command.type === "list" && command.state
                            ? `${suggestionStateNames[command.state]} suggestions`
                            : "Suggestions",
                    description: found.suggestions.length
                        ? found.suggestions
                              .map(
                                  (s) =>
                                      `**#${s.suggestionNo}** ${suggestionStateNames[s.state]}, ${votes(s)}: ${clip(s.text, 80)}`,
                              )
                              .join("\n")
                        : "No suggestions yet",
                    fields: found.nextBeforeSuggestionNo ? [["Next", code(`${list} next`)]] : [],
                })
            } else if (found.type === "vote")
                yield* reply(
                    found.vote && found.vote.choice !== "clear"
                        ? `You voted ${found.vote.choice} on suggestion #${found.suggestion.suggestionNo}${found.vote.via === "reaction" ? " with a reaction" : ""}`
                        : `You have not voted on suggestion #${found.suggestion.suggestionNo}`,
                )
            else if (found.type === "publication") {
                const detail = suggestionCard(found.suggestion, prefix, found.post)
                yield* card({
                    ...detail,
                    title: `${detail.title} card`,
                    fields: [
                        ...detail.fields!,
                        ["Post", found.post ? postStatus(found.post, found.suggestion, prefix) : "Not posted yet"],
                    ],
                })
            } else if (found.type === "suggestion") yield* card(suggestionCard(found.suggestion, prefix))
            return
        }
        if (command.type === "recount") {
            const start = `${prefix}suggest recount ${command.suggestionNo}`,
                key = pageKey(serverId, message, "suggest", "recount", command.suggestionNo)
            const position = command.next ? nextPosition<SuggestionRecountPosition>(key) : undefined
            if (command.next && position === undefined) {
                yield* reply(noNextPage(start))
                return
            }
            // Only staff read the card, and the card must be the suggestion's current one in this channel
            const found = yield* query({ type: "publication", suggestionNo: command.suggestionNo })
            if (
                found.type !== "publication" ||
                found.suggestion.channelId !== here ||
                (found.post && found.post.consumer?.type !== "suggestion-card")
            )
                return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
            const s = found.suggestion,
                post = found.post
            if (["completed", "declined", "withdrawn"].includes(s.state)) {
                yield* reply(`Voting is closed on suggestion #${s.suggestionNo}, so its reactions are not counted`)
                return
            }
            if (!post?.messageId || post.outcome !== "sent") {
                yield* reply(`Suggestion #${s.suggestionNo} has no posted card to count yet`)
                return
            }
            const counted = yield* recountSuggestion(
                store,
                serverId,
                client,
                {
                    suggestionNo: s.suggestionNo,
                    channelId: s.channelId,
                    cardChannelId: post.channelId,
                    messageId: post.messageId,
                },
                position,
            )
            rememberPosition(key, counted.next)
            if (worker && (counted.added || counted.cleared)) yield* worker.notify()
            yield* reply(
                counted.next
                    ? `Recounted ${counted.evaluated} reactions of suggestion #${s.suggestionNo} so far\nContinue: ${code(`${start} next`)}`
                    : `Recounted suggestion #${s.suggestionNo}: ${counted.added} vote${counted.added === 1 ? "" : "s"} added, ${counted.cleared} cleared, reactions match now`,
            )
            return
        }
        if (
            (command.type === "withdraw" ||
                command.type === "forget" ||
                command.type === "replace" ||
                command.type === "reconcile") &&
            !command.confirmed
        ) {
            yield* fresh()
            yield* reply(
                `${
                    command.type === "forget"
                        ? "Forgetting removes this suggestion with its votes. Posted messages stay"
                        : command.type === "withdraw"
                          ? "Withdrawing is final. The public card keeps the suggestion's text"
                          : command.type === "reconcile"
                            ? "This checks the posted card in Fluxer and records what it finds"
                            : "This posts the card again only when Fluxer confirms the old message is gone"
                }\nConfirm: ${code(`${prefix}suggest ${command.type} ${command.suggestionNo} confirm`)}`,
            )
            return
        }
        const createdAt = yield* sourceTimestamp(message)
        const member = (operation: SuggestionsMemberRequest["operation"]) =>
            fresh().pipe(
                Effect.flatMap((context) =>
                    store.member({ serverId, context, messageId: message.id, createdAt, operation }),
                ),
            )
        const manage = (operation: SuggestionsManageOperation, channelId = here) =>
            fresh(channelId).pipe(
                Effect.flatMap((context) =>
                    store.manage({ serverId, context, messageId: message.id, createdAt, operation }),
                ),
            )
        if (command.type === "submit" || command.type === "vote" || command.type === "withdraw") {
            let operation: SuggestionsMemberRequest["operation"]
            if (command.type === "vote")
                operation = { type: "vote", suggestionNo: command.suggestionNo, choice: command.vote }
            else if (command.type === "withdraw")
                operation = {
                    type: "withdraw",
                    suggestionNo: command.suggestionNo,
                    expectedRevision: yield* suggestionRevision("show", command.suggestionNo),
                    confirm: true,
                }
            else operation = command
            const result = yield* member(operation)
            const s = result.suggestion
            if (command.type === "withdraw") forgetSuggestionCard(client, serverId, s.suggestionNo)
            if (!result.duplicate) {
                if (worker) yield* worker.notify()
                yield* reply(
                    result.type === "vote"
                        ? result.accepted
                            ? `${command.type === "vote" && command.vote === "clear" ? "Vote taken back" : "Vote counted"}. Suggestion #${s.suggestionNo} has ${votes(s)}`
                            : `Your vote on suggestion #${s.suggestionNo} was not counted`
                        : command.type === "withdraw"
                          ? `Suggestion #${s.suggestionNo} withdrawn`
                          : `Suggestion #${s.suggestionNo} submitted. Its card appears in ${format.channelMention(s.threadId ?? s.channelId)} shortly`,
                )
            }
            return
        }
        let operation: SuggestionsManageOperation,
            channelId = here
        if (command.type === "configure") {
            if (command.channelId !== null)
                yield* readSuggestionDestination(client, serverId, message.author.id, command.channelId)
            // A forum destination needs its status tags before the first post
            const forum = command.channelId === null ? undefined : yield* readSuggestionForum(client, command.channelId)
            if (forum) {
                const fix = yield* ensureSuggestionTags(client, forum).pipe(
                    Effect.as(undefined),
                    Effect.catchTag("SuggestionTagError", (error) => Effect.succeed(error.fix)),
                )
                if (fix) {
                    yield* reply(`Suggestions need status tags in ${format.channelMention(forum.id)}. ${fix}`)
                    return
                }
            }
            operation = { type: "configure", expectedRevision: yield* settingsRevision, channelId: command.channelId }
            channelId = command.channelId ?? here
        } else if (command.type === "enable" || command.type === "disable")
            operation = {
                type: "settings",
                expectedRevision: yield* settingsRevision,
                enabled: command.type === "enable",
            }
        else if (command.type === "status")
            operation = { ...command, expectedRevision: yield* suggestionRevision("show", command.suggestionNo) }
        // Publication still reads a suggestion whose forgetting has started
        else if (command.type === "forget")
            operation = {
                type: "forget",
                suggestionNo: command.suggestionNo,
                expectedRevision: yield* suggestionRevision("publication", command.suggestionNo),
                confirm: true,
            }
        else {
            // The card's revision and generation come from this fresh read, and the known message is verified below
            const found = yield* query({ type: "publication", suggestionNo: command.suggestionNo })
            if (
                found.type !== "publication" ||
                !found.post?.messageId ||
                found.suggestion.channelId !== here ||
                found.post.consumer?.type !== "suggestion-card" ||
                found.post.consumer.suggestionNo !== command.suggestionNo ||
                found.post.consumer.cardGeneration !== found.suggestion.cardGeneration
            )
                return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
            const post = found.post
            // The backend names the suggestion's own post, which moderators can delete with the card in it
            const parent =
                post.channelId === here
                    ? here
                    : yield* readChannelParent(client, post.channelId).pipe(
                          Effect.catch((e) =>
                              Effect.gen(function* () {
                                  if (!errors.isNotFound(e, "channel") || found.suggestion.threadId !== post.channelId)
                                      return yield* Effect.fail(e)
                                  // Fluxer reports a hidden post as missing too, so NeonFlux has to be able to read the forum
                                  yield* readSuggestionCardContext(client, serverId, here)
                                  return "deleted" as const
                              }),
                          ),
                      )
            if (parent !== here && parent !== "deleted")
                return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
            const authority = yield* readSafetyAuthority(client, serverId, message.author.id, {
                channelId: parent === "deleted" ? here : post.channelId,
            })
            if (!authority.channel || authority.botId !== post.botId)
                return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
            const binding: SuggestionsPostBinding = {
                suggestionNo: command.suggestionNo,
                expectedRevision: found.suggestion.revision,
                cardGeneration: found.suggestion.cardGeneration,
                postNo: post.postNo,
                attemptId: post.attempt.attemptId,
                expectedGeneration: post.generation,
            }
            const native =
                parent === "deleted"
                    ? undefined
                    : yield* client.messages
                          .fetch({ channelId: post.channelId, id: post.messageId! }, { timeoutMs: 5000 })
                          .pipe(
                              Effect.catch((e) =>
                                  (command.type === "replace" || command.type === "reconcile") && errors.isNotFound(e)
                                      ? Effect.succeed(undefined)
                                      : Effect.fail(e),
                              ),
                          )
            if (command.type === "replace") {
                if (native) {
                    yield* reply(
                        `The card for suggestion #${command.suggestionNo} is still posted, so it was not replaced`,
                    )
                    return
                }
                operation = {
                    type: "replace",
                    ...binding,
                    confirm: true,
                    observation: {
                        originServerId: config.serverId,
                        status: "absent",
                        observedAt: yield* Clock.currentTimeMillis,
                        messageId: post.messageId!,
                        channelId: post.channelId,
                        botId: post.botId,
                    },
                }
            } else {
                if (!native) {
                    yield* reply(
                        `The card for suggestion #${command.suggestionNo} is gone from the channel. Post a new one with ${code(`${prefix}suggest replace ${command.suggestionNo} confirm`)}`,
                    )
                    return
                }
                yield* verifyPublishingMessage(native, {
                    serverId,
                    channelId: post.channelId,
                    messageId: post.messageId!,
                    botId: post.botId,
                    verifiedChannel: authority.channel,
                })
                const content = publishingMessageContent(native)
                if (!content) return yield* Effect.fail(new SuggestionsHandlingError({ stage: "identity" }))
                operation = {
                    type: "reconcile",
                    ...binding,
                    observation: {
                        originServerId: config.serverId,
                        observedAt: yield* Clock.currentTimeMillis,
                        messageId: native.id,
                        channelId: native.channelId,
                        botId: native.author.id,
                        content,
                    },
                }
            }
        }
        const result = yield* manage(operation, channelId)
        if (result.duplicate) return
        // A closed, forgotten or replaced card takes no votes any more. Changed settings, a card found again and one that opened again make the
        // next vote reaction read the cards again
        if (
            command.type === "forget" ||
            command.type === "replace" ||
            (command.type === "status" && ["completed", "declined"].includes(command.state))
        )
            forgetSuggestionCard(client, serverId, command.suggestionNo)
        else if (command.type !== "status") forgetSuggestionCards(client, serverId)
        else if (!knowsSuggestionCard(client, serverId, command.suggestionNo))
            forgetSuggestionCards(client, serverId, false)
        if (result.type === "settings") yield* rememberSuggestionDestination(client, serverId, result.settings)
        if (worker) yield* worker.notify()
        if (result.type === "settings") {
            const where = result.settings.channelId
                ? ` in ${format.channelMention(result.settings.channelId)}`
                : `. Set a channel with ${code(`${prefix}suggest configure #channel`)}`
            yield* reply(
                command.type === "configure"
                    ? command.channelId === null
                        ? "Suggestions have no channel now and are off"
                        : `Suggestions now go to ${format.channelMention(command.channelId)}`
                    : result.settings.enabled
                      ? `Suggestions are on${where}`
                      : "Suggestions are off",
            )
        } else if (result.type === "forgotten")
            yield* reply(
                result.complete
                    ? `Suggestion #${result.suggestionNo} forgotten. Posted messages stay`
                    : `Suggestion #${result.suggestionNo} is being forgotten. The rest of its votes go in the next minutes. Posted messages stay`,
            )
        else if (command.type === "status") {
            const state = suggestionStateNames[command.state].toLowerCase(),
                changed = `Suggestion #${command.suggestionNo} is now ${state}`,
                authorId = result.suggestion.authorId
            // Someone else's change reaches the author by DM, wherever staff sent it. The reply still notifies nobody
            let told = true
            if (authorId !== message.author.id) {
                const name = yield* serverLabel(client, serverId)
                const sent = yield* Effect.exit(
                    client.directMessages.send(
                        authorId,
                        {
                            content: `Your suggestion #${command.suggestionNo} in ${name} is now ${state}${command.reason ? `. Reason: ${command.reason}` : ""}`,
                            allowedMentions: AllowedMentions.none,
                        },
                        { timeoutMs: 5000 },
                    ),
                )
                if (Exit.isFailure(sent) && Cause.hasInterrupts(sent.cause)) return yield* Effect.failCause(sent.cause)
                told = Exit.isSuccess(sent)
            }
            yield* reply(told ? changed : `${changed}. NeonFlux could not tell the author by DM`)
        } else yield* card(suggestionCard(result.suggestion, prefix))
    }).pipe(
        Effect.catch((error) =>
            reply(
                error instanceof SuggestionsStoreError
                    ? (refusedReason(error) ??
                          (error.status === 409
                              ? "The suggestion changed while this command ran. Send the command again"
                              : error.status === 403
                                ? `That action is not allowed here. Check that suggestions are on, rules verification is complete, and the command is in the suggestions channel (admins check with ${code(`${prefix}suggest settings`)})`
                                : error.status === 404
                                  ? "That suggestion was not found. Check the number"
                                  : error.status === 429
                                    ? "Suggestions reached the daily command limit for this server. Try again later"
                                    : "The change could not be confirmed. Check the suggestion before you try again"))
                    : "NeonFlux could not check your access, the suggestion channel or the posted card, so nothing changed",
            ),
        ),
    )
}
