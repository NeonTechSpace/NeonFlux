import type { RolesRoleSnapshot } from "@neonflux/contracts/shared"
import {
    ONBOARDING_STEPS,
    type OnboardingOperation,
    type OnboardingProgress,
    type OnboardingStep,
    type OnboardingStepState,
    type OnboardingView,
} from "@neonflux/contracts/onboarding"
import { format, type BotEventContext, type Client } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { moderationActor } from "./moderation.ts"
import { sourceTimestamp } from "./responses.ts"
import { code, commandHelp, notSetUp, onOff, replyCard, replyText, type Card } from "./reply-style.ts"
import { readRoleAuthority, rolePermissionFix, RolePermissionError } from "./role-permissions.ts"
import { memberRoleWork, reconcileRoleChange, roleSnapshots } from "./roles.ts"
import { RolesStoreError, rolesErrorMessage, type RolesStore } from "./roles-store.ts"
import { readSafetyAuthority, SafetyPermissionError } from "./safety-permissions.ts"
import { onboardingHelp, type OnboardingCommand } from "./onboarding-command.ts"
import { OnboardingStoreError, type OnboardingStore } from "./onboarding-store.ts"
import type { CompletionRole, OnboardingRuntime } from "./onboarding.ts"
import type { GreetingsStore } from "./welcome-store.ts"

const stepLabel = (step: OnboardingStep) =>
    step.type === "rules"
        ? "Accept the server rules"
        : step.type === "panel"
          ? `Roles from the ${step.name} reaction panel`
          : step.type === "menu"
            ? `Roles from the ${step.name} role picker menu`
            : `${format.channelMention(step.channelId)} ${step.text}`
/** Why nobody gets the checklist while the greeting that carries it is off, and the command that turns that greeting on */
const greetingOff = (delivery: OnboardingView["settings"]["delivery"], prefix: string) =>
    `The ${delivery === "dm" ? "DM" : "welcome"} greeting is off, so new members do not get the checklist. ${code(`${prefix}welcome ${delivery === "dm" ? "dm " : ""}help`)} shows how to turn it on`
/** The checklist as staff configure it. gone are the channels of link steps that no longer exist */
const onboardingCard = (
    view: OnboardingView,
    prefix: string,
    greets: boolean,
    gone: ReadonlySet<string> = new Set(),
): Card => {
    const { settings } = view
    return {
        title: "Newcomer checklist",
        fields: [
            ["Status", onOff(settings.enabled)],
            ["Sent with", settings.delivery === "dm" ? "The DM greeting" : "The welcome greeting"],
            [
                "Steps",
                settings.steps
                    .map(
                        (step, index) =>
                            `${index + 1}. ${step.type === "link" && gone.has(step.channelId) ? `${step.text}. Its channel was deleted, so members do not see this step` : stepLabel(step)}`,
                    )
                    .join("\n") || `None yet. Add one with ${code(`${prefix}onboarding add rules`)}`,
            ],
            ["Completion role", settings.completionRoleId ? format.roleMention(settings.completionRoleId) : "Not set"],
        ],
        ...(settings.enabled && !greets ? { note: greetingOff(settings.delivery, prefix) } : {}),
    }
}
/** The link steps whose channels are gone, read from the server's channel list. Nothing counts as gone when the list cannot be read */
const goneChannels = (client: Client, serverId: string, view: OnboardingView) =>
    Effect.gen(function* () {
        const linked = view.settings.steps.flatMap((step) => (step.type === "link" ? [step.channelId] : []))
        if (!linked.length) return new Set<string>()
        const channels = yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })
        return new Set(linked.filter((id) => !channels.some((channel) => channel.id === id)))
    }).pipe(Effect.catch(() => Effect.succeed(new Set<string>())))
const marks: Record<OnboardingStepState, string> = { done: "Done", open: "To do", info: "Visit" }
/** A member's own checklist with what is left */
function progressReply(progress: OnboardingProgress, prefix: string, role?: CompletionRole): Card | string {
    if (!progress.enabled || !progress.steps.length) return "This server has no newcomer checklist"
    const notes: string[] = []
    if (progress.complete) notes.push("You finished the checklist. Welcome aboard")
    if (role === "added" && progress.grant) notes.push(`You now have ${format.roleMention(progress.grant.roleId)}`)
    if (role === "uncertain")
        notes.push(
            "Fluxer did not confirm the completion role, and NeonFlux does not try again on its own. Ask a moderator to check your roles",
        )
    if (role === "failed")
        notes.push(`The completion role could not be added. Run ${code(`${prefix}onboarding`)} again later`)
    if (role && typeof role === "object")
        notes.push(`The completion role could not be added. ${rolesErrorMessage(role.problem)}`)
    return {
        title: "Your newcomer checklist",
        description: progress.steps.map((step) => `${marks[step.state]}: ${step.text}`).join("\n"),
        ...(notes.length ? { note: notes.join("\n") } : {}),
    }
}
function describe(error: unknown) {
    if (error instanceof OnboardingStoreError) {
        if (error.code === "ROLE_NOT_ELIGIBLE")
            return "Choose a completion role below the NeonFlux role and your own highest role, with only ordinary member permissions and not a staff role"
        if (error.status === 403)
            return "Only the server owner or an Administrator can change the newcomer checklist, and at DEFCON 1 only turning it off works"
        if (error.status === 404)
            return "That panel, menu or step was not found. Check !roles list, !rolepicker menu list or !onboarding status"
        if (error.status === 409)
            return "That step is already on the checklist, or the checklist changed on the website. Check !onboarding status"
        if (error.status === 400)
            return `A checklist has at most ${ONBOARDING_STEPS} steps. Check the values with !onboarding help`
        return "The newcomer checklist is unavailable right now. Try again shortly"
    }
    if (error instanceof RolePermissionError)
        return rolePermissionFix(error) ?? "Current role permissions could not be read. Try again shortly"
    if (error instanceof RolesStoreError) return rolesErrorMessage(error)
    if (error instanceof SafetyPermissionError) return "Current permissions could not be read. Try again shortly"
    return "The onboarding command could not be completed"
}

export function handleOnboardingCommand(
    store: OnboardingStore | undefined,
    runtime: OnboardingRuntime | undefined,
    config: BotConfig,
    command: OnboardingCommand | { error: string },
    context: BotEventContext<"messageCreate">,
    stores: { roles?: RolesStore | undefined; greetings?: Pick<GreetingsStore, "policy"> | undefined } = {},
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    // Whether the greeting that carries the checklist is on. An answer that cannot be read raises no warning
    const greets = (view: OnboardingView) =>
        view.settings.enabled && stores.greetings
            ? stores.greetings.policy({ serverId: config.serverId }).pipe(
                  Effect.map((policy) => policy[view.settings.delivery]),
                  Effect.catch(() => Effect.succeed(true)),
              )
            : Effect.succeed(true)
    const reply = (content: string) => replyText(context, withPrefix(content, prefix)),
        card = (value: Card) => replyCard(context, config.serverId, value)
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId) return
        if (!store || !runtime) {
            yield* reply(notSetUp("Newcomer checklist"))
            return
        }
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* card(commandHelp(prefix, "onboarding", onboardingHelp))
            return
        }
        // The check runs in the author's line beside the event handlers, and says so first when it has to wait for their other role work
        if (command.type === "progress") {
            yield* memberRoleWork(
                client,
                serverId,
                message.author.id,
                Effect.gen(function* () {
                    const checked = yield* runtime.check(client, message.author.id),
                        progress = progressReply(checked.progress, prefix, checked.role)
                    yield* typeof progress === "string" ? reply(progress) : card(progress)
                }).pipe(Effect.catch((error) => reply(describe(error)))),
                reply("Your other role changes finish first. NeonFlux replies here when your checklist is checked"),
            )
            return
        }
        const authority = yield* readSafetyAuthority(
            client,
            serverId,
            message.author.id,
            command.type === "add" && command.step.type === "link" ? { channelId: command.step.channelId } : {},
        )
        if (!authority.isOwner && !authority.isAdmin) {
            yield* reply("Only the server owner or an Administrator can change the newcomer checklist")
            return
        }
        if (command.type === "status") {
            const view = yield* runtime.read,
                gone = yield* goneChannels(client, serverId, view)
            yield* card(onboardingCard(view, prefix, yield* greets(view), gone))
            // Members stop seeing these steps, also when the channel was deleted while the bot was away
            if (gone.size) yield* store.gone({ serverId, channelIds: [...gone] })
            return
        }
        if (command.type === "reconcile") {
            // An unconfirmed completion role is never given again by itself, so an administrator records what Fluxer shows
            yield* reply(
                stores.roles
                    ? yield* reconcileRoleChange(
                          stores.roles,
                          serverId,
                          client,
                          moderationActor(authority),
                          { messageId: message.id, createdAt: yield* sourceTimestamp(message) },
                          command.userId,
                          (key) => key === "onboarding",
                      )
                    : notSetUp("Newcomer checklist"),
            )
            return
        }
        let roles: RolesRoleSnapshot[] | undefined
        if (command.type === "role" && command.roleId)
            roles = roleSnapshots(
                yield* readRoleAuthority(client, serverId, message.author.id, {
                    configuration: true,
                    roleIds: [command.roleId],
                }),
            )
        const operation: OnboardingOperation =
            command.type === "add"
                ? { type: "step-add", step: command.step }
                : command.type === "remove"
                  ? { type: "step-remove", position: command.position }
                  : command
        const view = yield* store.manage({
            serverId,
            originServerId: authority.guild.id,
            messageId: message.id,
            createdAt: yield* sourceTimestamp(message),
            actor: moderationActor(authority),
            ...(roles ? { roles } : {}),
            operation,
        })
        yield* runtime.updated(view)
        const { settings } = view,
            off = (command.type === "module" || command.type === "delivery") && !(yield* greets(view)),
            steps = `The checklist has ${settings.steps.length} step${settings.steps.length === 1 ? "" : "s"} now`
        // The line can quote a link step's text, so it is sent as it is
        yield* replyText(
            context,
            command.type === "module"
                ? `The newcomer checklist is ${onOff(settings.enabled).toLowerCase()}${off ? `. ${greetingOff(settings.delivery, prefix)}` : ""}`
                : command.type === "delivery"
                  ? `The newcomer checklist now goes with the ${settings.delivery === "dm" ? "DM" : "welcome"} greeting${off ? `. ${greetingOff(settings.delivery, prefix)}` : ""}`
                  : command.type === "add"
                    ? `Step added: ${stepLabel(command.step)}. ${steps}`
                    : command.type === "remove"
                      ? `Step ${command.position} removed. ${steps}`
                      : settings.completionRoleId
                        ? `Members who finish the checklist now get ${format.roleMention(settings.completionRoleId)}`
                        : "Members who finish the checklist get no role now",
        )
    }).pipe(
        Effect.catch((error) => reply(describe(error))),
        Effect.asVoid,
    )
}
