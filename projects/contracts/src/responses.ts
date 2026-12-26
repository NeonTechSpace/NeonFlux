import { EmbedLimits } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import { Id, Ids, Int, List, Millis, Name, Str, Text, hasText, isName, origin } from "./common.ts"

// Custom commands and autoresponders

/** Lists show ten definitions per page */
export const RESPONSE_PAGE_SIZE = 10
/** A server holds at most this many custom commands and autoresponders together */
export const RESPONSE_DEFINITIONS = 100
export const ResponseKind = Schema.Literals(["custom", "auto"])
export type ResponseKind = typeof ResponseKind.Type
/**
 * Every built-in command, the one catalog that help pages, typo hints and the reserved custom command names follow. DM-only commands
 * never answer in a server, so help in a server leaves them out and a custom command may still take their names
 */
export const BUILT_IN_COMMANDS = [
    "ping",
    "help",
    "commands",
    "afk",
    "prefix",
    "replies",
    "nickname",
    "setup",
    "health",
    "recovery",
    "preset",
    "stats",
    "sidebar",
    "backup",
    "export",
    "mod",
    "automod",
    "security",
    "defcon",
    "logs",
    "appeal",
    "alerts",
    "invites",
    "roles",
    "verify",
    "autorole",
    "rolepicker",
    "temprole",
    "onboarding",
    "memberlist",
    "publish",
    "welcome",
    "goodbye",
    "custom",
    "auto",
    "sticky",
    "youtube",
    "twitch",
    "lockdown",
    "antinuke",
    "jail",
    "counter",
    "feed",
    "board",
    "remind",
    "giveaway",
    "cleanup",
    "ticket",
    "solved",
    "suggest",
    "helpdesk",
    "answer",
    "escalate",
    "rank",
    "leaderboard",
    "event",
    "milestone",
    "showcase",
    "profile",
    "level",
    "voice",
    "lfg",
    "previews",
    "report",
    "mydata",
] as const
export const DM_ONLY_COMMANDS = ["mydata"] as const
type BuiltInCommand = (typeof BUILT_IN_COMMANDS)[number]
export type ServerCommand = Exclude<BuiltInCommand, (typeof DM_ONLY_COMMANDS)[number]>
/**
 * The words people know from other bots, such as !ban, which run the moderation command they stand for. They stay free as custom
 * command names, and a server's own custom command with such a name answers instead
 */
export const MODERATION_WORDS = [
    "ban",
    "tempban",
    "unban",
    "kick",
    "warn",
    "warnings",
    "mute",
    "tempmute",
    "unmute",
    "timeout",
    "untimeout",
    "purge",
    "slowmode",
    "lock",
    "unlock",
    "unjail",
    "case",
    "cases",
] as const
export const ModerationWord = Schema.Literals(MODERATION_WORDS)
export type ModerationWord = typeof ModerationWord.Type
/**
 * Built-in commands that came after servers had given these names to custom commands of their own. Like the moderation words they stay
 * free, and a server's own custom command with such a name answers instead
 */
export const YIELDING_COMMANDS = ["previews", "report"] as const
export type YieldingCommand = (typeof YIELDING_COMMANDS)[number]
export const isYieldingCommand = (value: string | undefined): value is YieldingCommand =>
    (YIELDING_COMMANDS as readonly (string | undefined)[]).includes(value)
/** The names a server's own custom command takes over from NeonFlux */
export const OWN_COMMAND_NAMES = [...MODERATION_WORDS, ...YIELDING_COMMANDS] as const
export const OwnCommandName = Schema.Literals(OWN_COMMAND_NAMES)
/** Whether a lowercase name can name a custom command or autoresponder: a stored name that no server command keeps for itself */
export const isResponseName = (value: string) =>
    isName(value) &&
    (!(BUILT_IN_COMMANDS as readonly string[]).includes(value) ||
        isYieldingCommand(value) ||
        (DM_ONLY_COMMANDS as readonly string[]).includes(value))
/** A stored name. Requests may name a definition in any case and with surrounding space, which the backend removes */
const name = Name
export const ResponseTrigger = Schema.Struct({ mode: Schema.Literals(["exact", "contains"]), text: Text(200) })
export type ResponseTrigger = typeof ResponseTrigger.Type
export const ResponseReply = Schema.Union([
    Schema.Struct({ type: Schema.Literal("text"), text: Text(2000) }),
    Schema.Struct({
        type: Schema.Literal("embed"),
        embed: Schema.Struct({
            title: Str(EmbedLimits.title),
            description: Text(4000),
            color: Schema.optionalKey(Int(0, EmbedLimits.colorMax)),
        }),
    }),
])
export type ResponseReply = typeof ResponseReply.Type
/** The placeholders the backend fills in when it renders a reply */
export const RESPONSE_PLACEHOLDERS = [
    "user.name",
    "user.id",
    "user.mention",
    "channel.id",
    "server.id",
    "args",
] as const
const placeholders = new Set<string>(RESPONSE_PLACEHOLDERS)
/** A placeholder by its name. The words after a command can carry a text for when there are none, as in {args|everyone} */
export const RESPONSE_PLACEHOLDER = /\{([^{}|]*)(?:\|([^{}]*))?\}/g
const templated = (value: string) =>
    [...value.matchAll(/\{([^{}]*)\}/g)].every(
        ([, inside]) => placeholders.has(inside!) || inside!.startsWith("args|"),
    ) &&
    // A brace inside that text would leave the placeholder itself in the answer
    !value.replace(RESPONSE_PLACEHOLDER, "").includes("{args|")
/** A reply as the bot sends it. It may use only the placeholders the backend fills in when it renders the reply */
export const ResponseReplyInput = ResponseReply.check(
    Schema.makeFilter((reply) =>
        reply.type === "text"
            ? templated(reply.text)
            : templated(reply.embed.title) && templated(reply.embed.description),
    ),
)
/** A trigger as the bot sends it. The backend stores its text trimmed */
export const ResponseTriggerInput = Schema.Struct({
    mode: ResponseTrigger.fields.mode,
    text: Schema.String.check(Schema.makeFilter((value: string) => hasText(value) && value.trim().length <= 200)),
})
/** The channels and roles a definition may be limited to, Fluxer's limits of channels and roles in a server */
export const RESPONSE_SCOPE_CHANNELS = 500,
    RESPONSE_SCOPE_ROLES = 250
export const ResponseDefinition = Schema.Struct({
    kind: ResponseKind,
    name,
    reply: ResponseReply,
    trigger: Schema.optionalKey(ResponseTrigger),
    channelIds: Ids(RESPONSE_SCOPE_CHANNELS).check(Schema.isUnique()),
    roleIds: Ids(RESPONSE_SCOPE_ROLES).check(Schema.isUnique()),
    cooldownSeconds: Int(0, 3600),
    priority: Int(-100, 100),
    enabled: Schema.Boolean,
    createdAt: Millis,
    updatedAt: Millis,
}).check(
    Schema.makeFilter(
        (definition) =>
            definition.createdAt <= definition.updatedAt &&
            (definition.kind === "auto" ? definition.trigger !== undefined : definition.trigger === undefined),
    ),
)
export type ResponseDefinition = typeof ResponseDefinition.Type

// Operations as the bot sends them. The backend lowercases and trims names, trims triggers and lists each channel and role once
const named = { name: Schema.String },
    op = <const T extends string, F extends Schema.Struct.Fields>(type: T, fields: F) =>
        Schema.Struct({ type: Schema.Literal(type), ...fields })
const update = <const F extends string, S extends Schema.Struct.Fields>(field: F, fields: S) =>
    op("update", { ...named, field: Schema.Literal(field), ...fields })
const reads = [op("show", named), op("list", { page: Schema.optionalKey(Int(1)) })]
const changes = [
    update("response", { reply: ResponseReplyInput }),
    update("channels", { channelIds: Ids(RESPONSE_SCOPE_CHANNELS) }),
    update("roles", { roleIds: Ids(RESPONSE_SCOPE_ROLES) }),
    update("cooldown", { cooldownSeconds: ResponseDefinition.fields.cooldownSeconds }),
    Schema.Struct({ type: Schema.Literals(["enable", "disable", "delete"]), ...named }),
    op("module", { enabled: Schema.Boolean }),
]
const customChanges = [...changes, op("create", { ...named, reply: ResponseReplyInput })]
const autoChanges = [
    ...changes,
    op("create", { ...named, reply: ResponseReplyInput, trigger: ResponseTriggerInput }),
    update("trigger", { trigger: ResponseTriggerInput }),
    update("priority", { priority: ResponseDefinition.fields.priority }),
]
export const ResponseCommonOperation = Schema.Union([...reads, ...changes])
export type ResponseCommonOperation = typeof ResponseCommonOperation.Type
export const ResponseCustomOperation = Schema.Union([...reads, ...customChanges])
export type ResponseCustomOperation = typeof ResponseCustomOperation.Type
/** Tries a sample as if the sender had written it in this channel with these roles. It reads and writes nothing */
const test = op("test", {
    text: Str(20000),
    channelId: Id,
    parentChannelId: Schema.optionalKey(Id),
    roleIds: Ids(1000),
})
export const ResponseAutoOperation = Schema.Union([...reads, test, ...autoChanges])
export type ResponseAutoOperation = typeof ResponseAutoOperation.Type
const source = {
    ...origin,
    serverId: Id,
    messageId: Id,
    createdAt: Millis,
    actorId: Id,
    adminAuthorized: Schema.Boolean,
}
export const ResponseManageRequest = Schema.Union([
    Schema.Struct({ ...source, kind: Schema.Literal("custom"), operation: ResponseCustomOperation }),
    Schema.Struct({ ...source, kind: Schema.Literal("auto"), operation: ResponseAutoOperation }),
])
export type ResponseManageRequest = typeof ResponseManageRequest.Type
export const ResponseManageResult = Schema.Union([
    Schema.Struct({ duplicate: Schema.Literal(true) }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("definition"),
        definition: ResponseDefinition,
        /** Set on a new one while its feature is off, so it answers nobody yet */
        moduleOff: Schema.optionalKey(Schema.Literal(true)),
    }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("list"),
        kind: ResponseKind,
        page: Int(),
        totalPages: Int(),
        total: Int(),
        moduleEnabled: Schema.Boolean,
        definitions: List(ResponseDefinition, RESPONSE_PAGE_SIZE),
    }),
    Schema.Struct({ duplicate: Schema.Literal(false), type: Schema.Literal("deleted"), kind: ResponseKind, name }),
    /** What a sample would do: prefix text never triggers, off means autoresponders are off, answer names the winner and a better
     *  match skipped for its cooldown, cooling means only matches in their cooldown, none means no match */
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("test"),
        outcome: Schema.Literals(["prefix", "off", "none", "cooling", "answer"]),
        answer: Schema.optionalKey(
            Schema.Struct({ name, mode: ResponseTrigger.fields.mode, priority: ResponseDefinition.fields.priority }),
        ),
        cooling: Schema.optionalKey(name),
    }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("module"),
        kind: ResponseKind,
        enabled: Schema.Boolean,
    }),
])
export type ResponseManageResult = typeof ResponseManageResult.Type
/** A website save of one whole definition, which the backend checks like a chat change */
const saved = <F extends Schema.Struct.Fields>(fields: F) =>
    Schema.Struct({
        type: Schema.Literals(["definition-create", "definition-update"]),
        definition: Schema.Struct({
            ...named,
            reply: ResponseReplyInput,
            channelIds: Ids(RESPONSE_SCOPE_CHANNELS),
            roleIds: Ids(RESPONSE_SCOPE_ROLES),
            cooldownSeconds: ResponseDefinition.fields.cooldownSeconds,
            priority: ResponseDefinition.fields.priority,
            enabled: Schema.Boolean,
            ...fields,
        }),
    })
/** The website saves of a whole custom command, which has no trigger, and of a whole autoresponder, which needs one */
export const ResponseCustomSave = saved({}),
    ResponseAutoSave = saved({ trigger: ResponseTriggerInput })
/** A dashboard configuration job's change, which reads nothing */
export const ResponseConfigurationOperation = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("custom"), operation: Schema.Union([...customChanges, ResponseCustomSave]) }),
    Schema.Struct({ kind: Schema.Literal("auto"), operation: Schema.Union([...autoChanges, ResponseAutoSave]) }),
])
export type ResponseConfigurationOperation = typeof ResponseConfigurationOperation.Type

const message = {
    serverId: Id,
    messageId: Id,
    createdAt: Millis,
    channelId: Id,
    /** For a message in a thread, the thread's parent channel. Channel restrictions match either channel */
    parentChannelId: Schema.optionalKey(Id),
    userId: Id,
    userName: Schema.String.check(
        Schema.isMaxLength(256),
        Schema.makeFilter((value: string) => value.trim() !== ""),
    ),
    content: Str(20000),
}
const threaded = Schema.makeFilter(
    (value: { channelId: string; parentChannelId?: string }) => value.parentChannelId !== value.channelId,
)
export const ResponseEvaluateRequest = Schema.Struct({ ...message, roleIds: Ids(1000) }).check(threaded)
export type ResponseEvaluateRequest = typeof ResponseEvaluateRequest.Type
/**
 * What the bot sends. It omits roleIds until it has read the member, and the backend answers memberRequired when a
 * definition could reply, so every reply follows a fresh member read. triggers asks for autoTriggers with a plain refusal, which the
 * bot sends only while it holds no list, so later checks stay small. waits asks for the time left when a command still cools down
 */
export const ResponseEvaluateInput = Schema.Struct({
    ...message,
    roleIds: Schema.optionalKey(Ids(1000)),
    triggers: Schema.optionalKey(Schema.Literal(true)),
    waits: Schema.optionalKey(Schema.Literal(true)),
}).check(threaded)
export type ResponseEvaluateInput = typeof ResponseEvaluateInput.Type
/** An enabled autoresponder's trigger as it is matched: lowercase, which can make a 200-character text longer */
export const ResponseAutoTrigger = Schema.Struct({ mode: ResponseTrigger.fields.mode, text: Str(400) })
export type ResponseAutoTrigger = typeof ResponseAutoTrigger.Type
/** Whether a message's text fires a trigger. The bot and the backend share this rule, so a message the bot skips is one the backend would not answer */
export const triggerMatches = (trigger: ResponseTrigger, content: string) => {
    const text = content.trim().toLowerCase(),
        needle = trigger.text.toLowerCase()
    return trigger.mode === "exact" ? text === needle : text.includes(needle)
}
// The role request comes first, because the plain refusal would otherwise accept it and drop the extra key
export const ResponseEvaluateResult = Schema.Union([
    Schema.Struct({ send: Schema.Literal(false), memberRequired: Schema.Literal(true) }),
    /** A custom command of that name exists but did not reply, for example during its cooldown or while custom commands are off */
    Schema.Struct({
        send: Schema.Literal(false),
        defined: Schema.Literal(true),
        waitSeconds: Schema.optionalKey(Int(1, 3600)),
    }),
    /** No custom command has that name. These are the ones the member could use here, for a typo hint */
    Schema.Struct({ send: Schema.Literal(false), customNames: Schema.Array(name) }),
    /**
     * Ordinary text no autoresponder answered. autoIdle says no enabled one exists, and autoTriggers, when asked for, lists the trigger
     * of every enabled one, so the bot asks again only for text that fires a trigger until the autoresponders change
     */
    Schema.Struct({
        send: Schema.Literal(false),
        autoIdle: Schema.optionalKey(Schema.Literal(true)),
        autoTriggers: Schema.optionalKey(List(ResponseAutoTrigger, RESPONSE_DEFINITIONS)),
    }),
    Schema.Struct({ send: Schema.Literal(true), messageId: Id, ruleName: name, reply: ResponseReply }),
])
export type ResponseEvaluateResult = typeof ResponseEvaluateResult.Type
