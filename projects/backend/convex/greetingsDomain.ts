import { cutText } from "@neonflux/contracts/common"
import type {
    GreetingsContext,
    GreetingsMemberContext,
    GreetingsRoute,
    GreetingsSettings,
} from "@neonflux/contracts/greetings"
import { PublishingContent } from "@neonflux/contracts/publishing-base"
import { Schema, type Types } from "effect"
import { publishingContent } from "./publishingDomain.ts"
import { fail, requireReadMember, ids, integer } from "./validation.ts"
export const GREETING_DAY = 86400000
/** How long a greeting waits for a member who has not verified yet, since staff may let someone in many days after they joined */
export const GREETING_VERIFY = 30 * GREETING_DAY
export const GREETING_WINDOW = 180000
export const GREETING_NATIVE = 5000
export const GREETING_MARGIN = 5000
export const GREETING_BATCH = 32
/** Greetings that go out at once after a quiet time, so a newcomer's welcome and direct message arrive together. A rush goes on at the set pace */
export const GREETING_BURST = 5
/** When the next greeting may go out after one that goes out now */
export function nextGreetingAt(now: number, nextClaimAt: number, claimsPerMinute: number): number {
    const gap = Math.ceil(60000 / claimsPerMinute),
        burst = Math.min(GREETING_BURST, claimsPerMinute)
    return Math.max(nextClaimAt, now - (burst - 1) * gap) + gap
}
/** How long a verified greeting waits between checks while rules verification is off, since only turning it on can change the answer */
export const GREETING_HELD = 600000
/** How long it waits between checks after its first day. Whoever verifies is greeted at once anyway, so few checks are enough for the others */
export const GREETING_LONG_HELD = 6 * 3600000
export const greetingRoutes: GreetingsRoute[] = ["welcome", "dm", "goodbye"]
export const defaultGreetings = (): GreetingsSettings => ({
    routes: {
        welcome: { revision: 1, enabled: false, timing: "join" },
        dm: { revision: 1, enabled: false, timing: "join" },
        goodbye: { revision: 1, enabled: false, timing: "join" },
    },
    claimsPerMinute: 10,
    retentionDays: 30,
})
export const greetingMember = (member: GreetingsMemberContext): GreetingsMemberContext => ({
    ...member,
    roleIds: ids(member.roleIds, 1000),
})
/** A decoded context, checked to be fresh and to name the bound member */
export function greetingContext(context: GreetingsContext, now: number, userId: string): GreetingsContext {
    requireReadMember(context, userId)
    integer(context.observedAt, now - 60000, now + 1000)
    return { ...context, member: context.member && greetingMember(context.member) }
}
/** Changes every text of a message. raw marks the ones Fluxer shows as they are: An embed's title, author and footer */
function mapText(content: PublishingContent, transform: (value: string, raw?: true) => string): PublishingContent {
    const result: Types.DeepMutable<PublishingContent> = structuredClone(content),
        e = result.embed
    result.content = transform(result.content)
    if (e) {
        if (e.title !== undefined) e.title = transform(e.title, true)
        if (e.description !== undefined) e.description = transform(e.description)
        if (e.author) e.author.name = transform(e.author.name, true)
        if (e.footer) e.footer.text = transform(e.footer.text, true)
        if (e.image?.description !== undefined) e.image.description = transform(e.image.description)
        if (e.thumbnail?.description !== undefined) e.thumbnail.description = transform(e.thumbnail.description)
        for (const field of e.fields ?? []) {
            field.name = transform(field.name)
            field.value = transform(field.value)
        }
    }
    return result
}
/** The placeholders a route's text may use */
export const greetingPlaceholders = (destination: GreetingsRoute) => [
    "user.name",
    "user.id",
    "user.mention",
    "server.name",
    "server.id",
    ...(destination === "dm" ? [] : ["channel.id"]),
]
export function greetingTemplate(value: unknown, destination: GreetingsRoute): PublishingContent {
    const result = publishingContent(value, true),
        allowed = greetingPlaceholders(destination)
    mapText(result, (value) => {
        for (const m of value.matchAll(/\{([^{}]+)\}/g))
            if (!allowed.includes(m[1]!)) fail(400, "Unsupported greeting placeholder")
        return value
    })
    const e = result.embed
    for (const value of [
        e?.url,
        e?.timestamp,
        e?.author?.url,
        e?.author?.iconUrl,
        e?.footer?.iconUrl,
        e?.image?.url,
        e?.thumbnail?.url,
    ])
        if (value && /[{}]/.test(value))
            fail(400, "Placeholders like {user.name} can only be used in message text, not in links or image URLs")
    return result
}
export function renderGreeting(
    content: PublishingContent,
    destination: GreetingsRoute,
    serverId: string,
    member: Pick<GreetingsMemberContext, "userId" | "userName" | "serverName">,
    channelId?: string,
) {
    const clean = (value: string) => value.replace(/[\u000c\u202e]/g, ""),
        escape = (value: string) => clean(value).replace(/[[\]()\\*_~`@#\-|:<>]/gu, "\\$&")
    const names = { "user.name": member.userName, "server.name": member.serverName }
    const values: Record<string, string> = {
        "user.name": escape(names["user.name"]),
        "user.id": member.userId,
        "user.mention": `<@${member.userId}>`,
        "server.name": escape(names["server.name"]),
        "server.id": serverId,
        ...(destination !== "dm" && channelId ? { "channel.id": channelId } : {}),
    }
    // Without formatting a name needs no protection from it, and the backslashes would show
    const rawValues: Record<string, string> = {
        ...values,
        "user.name": clean(names["user.name"]),
        "server.name": clean(names["server.name"]),
    }
    const template = greetingTemplate(content, destination),
        fits = Schema.is(PublishingContent)
    // A saved template is within Fluxer's limits but its filled-in text may not be. The text or the embed that would pass them has each of its texts
    // cut back to its template length, never splitting a character, so a valid template always renders
    const fill = (cut: boolean) =>
        mapText(template, (value, raw) => {
            const from = raw ? rawValues : values,
                filled = value.replace(/\{([^{}]+)\}/g, (_, key: string) => from[key] ?? "")
            return cut && filled.length > value.length ? cutText(filled, value.length) : filled
        })
    const full = fill(false),
        short = fill(true),
        embed = full.embed && (fits({ content: "", embed: full.embed }) ? full.embed : short.embed!)
    const rendered = {
        content: fits({ content: full.content }) ? full.content : short.content,
        ...(embed ? { embed } : {}),
    }
    // Fluxer notifies only for mentions in the message text, so a channel greeting that mentions the member only in its embed also names them
    // in the text. A text already at its limit is sent without the added mention, since the greeting matters more than the ping
    const mention = values["user.mention"]!
    const pinged =
        destination !== "dm" &&
        !rendered.content.includes(mention) &&
        JSON.stringify(rendered.embed ?? {}).includes(mention)
    const named = pinged
        ? { ...rendered, content: rendered.content ? `${mention} ${rendered.content}` : mention }
        : rendered
    return publishingContent(Schema.is(PublishingContent)(named) ? named : rendered, true)
}
