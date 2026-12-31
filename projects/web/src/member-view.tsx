import { useState } from "react"
import type { ReactNode } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { filterPattern, textFilters, textMatches } from "@neonflux/contracts/message-filters"
import {
    cardContent,
    caughtBy,
    noticeCard,
    ticketIntroduction,
    type MemberCard,
    type NoticeAction,
} from "@neonflux/contracts/member-notices"
import type { AutomodRule } from "@neonflux/contracts/moderation"
import { matchesAttachmentRule } from "@neonflux/contracts/security-guards"
import type { TicketVisibility } from "@neonflux/contracts/tickets"
import { readDraft, useDraftScope, useDraftVersion } from "./drafts"
import { FluxerMarkdown, FluxerMessagePreview } from "./fluxer-preview"
import type { MentionNames } from "./mentions"
import { Choices, spell } from "./protect-parts"

/** How the server's replies look, and whether one bot serves several servers, so its direct messages name the server */
export interface ReplyLook {
    replyStyle?: "embed" | "text" | undefined
    multi?: boolean | undefined
}
/** The case number and the moment in every sample, so nothing changes while someone reads */
const CASE = 42
const NOON = new Date().setHours(12, 0, 0, 0)

/** The name of the server in the messages it sends */
export const useServerName = () => useDraftScope()?.serverName || "your server"
/** What a switch or field on this page is set to, also before it is saved */
export function useDrafted<T extends string | boolean>(form: string, field: string, saved: T): T {
    const scope = useDraftScope()
    useDraftVersion()
    const value = scope && readDraft<{ values?: Record<string, unknown> }>(scope, form)?.values?.[field]
    return typeof value === typeof saved ? (value as T) : saved
}

/** A direct message from NeonFlux, in the words the bot sends */
export function DirectMessage({
    card,
    look,
    heading = "Direct message",
    names,
}: {
    card: MemberCard
    look: ReplyLook
    heading?: string
    names?: MentionNames | undefined
}) {
    return (
        <FluxerMessagePreview message={cardContent(card, look.replyStyle)} heading={heading} names={names} warning="" />
    )
}
/** The direct message about an action of NeonFlux or of the staff */
function useNotice(look: ReplyLook) {
    const scope = useDraftScope(),
        server = useServerName()
    return (
        action: NoticeAction,
        reason: string,
        appeals: boolean,
        more: { channel?: string; seconds?: number } = {},
    ) => {
        const card = noticeCard({
            action,
            server,
            reason,
            caseNo: CASE,
            channel: more.channel,
            until: more.seconds ? `<t:${Math.floor(NOON / 1000) + more.seconds}:s>` : undefined,
            appeals: appeals && action !== "delete",
            option: look.multi && scope ? ` --server ${scope.serverId}` : "",
        })
        return look.multi && look.replyStyle !== "text" ? { ...card, footer: server } : card
    }
}
/** Shows one of several things and keeps the room of the largest, so nothing below moves when it changes */
function Stack({ shown, children }: { shown: string; children: Record<string, ReactNode> }) {
    return (
        <div className="view-stack">
            {Object.entries(children).map(([key, child]) => (
                <div key={key} data-shown={key === shown || undefined} aria-hidden={key !== shown || undefined}>
                    {child}
                </div>
            ))}
        </div>
    )
}

/** Someone who writes in a channel */
function MemberMessage({
    name = "Alex",
    mark,
    gone = false,
    children,
}: {
    name?: string
    mark?: ReactNode
    gone?: boolean
    children: ReactNode
}) {
    return (
        <div className="fx-msg fx-msg-member" data-gone={gone || undefined}>
            <span className="fx-msg-avatar" aria-hidden="true">
                {name.slice(0, 1)}
            </span>
            <div className="fx-msg-body">
                <div className="fx-msg-head">
                    <span className="fx-msg-author">{name}</span>
                    {mark}
                </div>
                <div className="fx-msg-content">{children}</div>
            </div>
        </div>
    )
}

/** What a filter catches as it stands in the form */
export interface FilterDraft {
    type: AutomodRule["type"]
    patterns: readonly string[]
    domainMode: AutomodRule["domainMode"]
    threshold: number
    windowSeconds: number
    action: AutomodRule["action"]
    durationSeconds: number
}
const people = ["Mia", "Ben", "Lea", "Sam", "Rin", "Jo", "Kai", "Noa", "Tom", "Ada", "Eli", "Zoe"]
/** A message the filter would stop, from the first entry of its own list */
function sampleOf({ type, patterns, domainMode, threshold }: FilterDraft): string {
    const [first] = patterns
    if (type === "words") return first ? `Hey all, ${first.replace(/^\*|\*$/g, "")}` : "free nitro here"
    if (type === "domains") return `Look at https://${first && domainMode === "block" ? first : "example.com"}/offer`
    if (type === "invites") return `Join us: ${first ?? "fluxer.gg/"}hangout`
    if (type === "deceptive-links") return "Free gift: https://fluxer-gift.com"
    if (type === "mentions")
        return `${people
            .slice(0, Math.min(Math.max(threshold, 1), people.length))
            .map((name) => `@${name}`)
            .join(" ")} look!`
    if (type === "attachments") return domainMode === "block" ? `setup.${first ?? "exe"}` : "setup.exe"
    return ""
}
/** The filters that count over time catch the last of several messages, which the scene plays instead of a text to try */
const bursts: Partial<
    Record<AutomodRule["type"], { unit: string; lines: readonly { name?: string; text: string }[] }>
> = {
    spam: { unit: "Message", lines: [{ text: "hey" }, { text: "anyone here?" }, { text: "hello??" }] },
    repeat: {
        unit: "Time",
        lines: [{ text: "Check out my shop" }, { text: "Check out my shop" }, { text: "Check out my shop" }],
    },
    "channel-burst": {
        unit: "Channel",
        lines: [{ text: "Check out my shop" }, { text: "Check out my shop" }, { text: "Check out my shop" }],
    },
    "raid-wave": {
        unit: "Account",
        lines: [
            { name: "Nova", text: "Join the giveaway" },
            { name: "Finn", text: "Join the giveaway" },
            { text: "Join the giveaway" },
        ],
    },
    "mention-rate": { unit: "Mention", lines: [{ text: "@Mia hey" }, { text: "@Ben hey" }, { text: "@Lea hey" }] },
    "link-rate": {
        unit: "Link",
        lines: [
            { text: "https://example.com/1" },
            { text: "https://example.com/2" },
            { text: "https://example.com/3" },
        ],
    },
}
function catches(filter: FilterDraft, text: string) {
    const { type, domainMode, threshold } = filter,
        patterns = filter.patterns.map((pattern) => filterPattern(pattern, type))
    if (type === "attachments")
        return Boolean(text.trim()) && matchesAttachmentRule([{ filename: text }], patterns, domainMode)
    if (type === "mentions")
        return (
            /(^|\s)@(everyone|here)\b/.test(text) ||
            new Set(text.match(/(?<![\p{L}\p{N}_])@[\p{L}\p{N}_]+/gu)).size >= threshold
        )
    return textFilters.includes(type) && textMatches({ type, patterns: [...patterns], domainMode }, text)
}

/** A channel to write in as a member, beside what that member then hears. The answer comes from the check the real filter uses */
export function FilterScene({
    filter,
    channel = "general",
    power,
    appeals,
    look,
}: {
    filter: FilterDraft
    channel?: string | undefined
    power: "Off" | "Watch only" | "Act"
    appeals: boolean
    look: ReplyLook
}) {
    // Until someone writes, the sample follows the filter's own settings
    const [typed, setTyped] = useState<{ type: string; text: string }>()
    const notice = useNotice(look),
        { type, action } = filter,
        burst = bursts[type],
        file = type === "attachments",
        text = typed?.type === type ? typed.text : sampleOf(filter),
        hit = burst ? true : catches(filter, text),
        gone = hit && (action === "delete" || action === "timeout"),
        told = hit && action !== "log"
    const count = Math.max(1, Math.min(filter.threshold || 1, 100)),
        lines = burst?.lines.slice(-Math.min(count, 3)) ?? []
    const verdict = gone ? "Removed" : hit ? "Stays" : "Passes",
        mark = (
            <span className="view-mark" data-hit={hit || undefined} role="status">
                {verdict}
                {burst && `, ${burst.unit.toLowerCase()} ${count} in ${spell(filter.windowSeconds || 1)}`}
            </span>
        )
    return (
        <div className="filter-scene">
            <section className="message-preview fx-preview-shell" aria-label="Try the filter">
                <div className="fx-preview-chrome">
                    <div className="fx-preview-channel">
                        <span className="fx-channel-prefix" aria-hidden="true">
                            #
                        </span>
                        <h3 className="fx-preview-title">{channel}</h3>
                    </div>
                </div>
                <div className="fx-chat-stage">
                    {burst ? (
                        lines.map((line, index) => {
                            const last = index === lines.length - 1
                            return (
                                <MemberMessage
                                    key={index}
                                    {...(line.name ? { name: line.name } : {})}
                                    gone={last && gone}
                                    mark={last && mark}
                                >
                                    {line.text}
                                </MemberMessage>
                            )
                        })
                    ) : (
                        <>
                            <MemberMessage name="Mia">Morning everyone</MemberMessage>
                            <MemberMessage name="Ben">Who won last night?</MemberMessage>
                            <MemberMessage gone={gone} mark={mark}>
                                {file ? <span className="view-file">{text || "\u00a0"}</span> : text || "\u00a0"}
                            </MemberMessage>
                        </>
                    )}
                </div>
                {!burst && (
                    <input
                        className="view-write"
                        aria-label={file ? "Upload a file as a member" : "Write as a member"}
                        placeholder={file ? "setup.exe" : "Write as a member"}
                        maxLength={300}
                        value={text}
                        onChange={(event) => setTyped({ type, text: event.target.value })}
                        // Enter would save the filter this stands in
                        onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
                    />
                )}
            </section>
            <div className="view-told">
                <Stack shown={told ? "told" : "quiet"}>
                    {{
                        told: (
                            <DirectMessage
                                look={look}
                                card={notice(action === "log" ? "delete" : action, caughtBy[type], appeals, {
                                    channel: `#${channel}`,
                                    ...(action === "timeout" ? { seconds: filter.durationSeconds || 1 } : {}),
                                })}
                            />
                        ),
                        quiet: <p className="view-quiet">{hit ? "Only the staff hear of it" : "Alex hears nothing"}</p>,
                    }}
                </Stack>
            </div>
            {power !== "Act" && (
                <p className="field-help">
                    {power === "Watch only"
                        ? "The filters only watch right now, so for now this is just written down"
                        : "The filters are off right now, so for now nothing happens"}
                </p>
            )}
        </div>
    )
}

const punishments: { value: NoticeAction; label: string }[] = [
    { value: "warn", label: "Warning" },
    { value: "timeout", label: "Timeout" },
    { value: "kick", label: "Kick" },
    { value: "ban", label: "Ban" },
]
/** What a member reads when staff act on them */
export function NoticeScene({ appeals, look }: { appeals: boolean; look: ReplyLook }) {
    const [action, setAction] = useState("warn"),
        notice = useNotice(look)
    return (
        <div className="notice-scene">
            <Choices slim hideLabel label="After a" value={action} options={punishments} onChange={setAction} />
            <Stack shown={action}>
                {Object.fromEntries(
                    punishments.map(({ value }) => [
                        value,
                        <DirectMessage
                            key={value}
                            look={look}
                            card={notice(value, "Kept posting ads after being asked to stop", appeals, {
                                ...(value === "timeout" ? { seconds: 3600 } : {}),
                            })}
                        />,
                    ]),
                )}
            </Stack>
        </div>
    )
}

const viewers = [
    { value: "member", label: "Alex" },
    { value: "team", label: "Team" },
    { value: "others", label: "Others" },
]
/** The server as three people see it while Alex has a ticket open */
export function TicketRoom({
    category,
    questions,
    visibility,
    teamRoleIds,
    prefix = "!",
    look,
    names,
}: {
    category: string
    questions: boolean
    visibility: TicketVisibility
    /** The roles a new ticket mentions */
    teamRoleIds: readonly string[]
    prefix?: string | undefined
    look: ReplyLook
    names?: MentionNames | undefined
}) {
    const [viewer, setViewer] = useState("member"),
        inside = viewer !== "others" || visibility === "public"
    const message: PublishingContent = ticketIntroduction({
        category,
        ticketNo: 12,
        requester: "{user.mention}",
        questions,
        visibility,
        teamRoleIds,
        prefix,
        style: look.replyStyle ?? "embed",
    })
    return (
        <section className="message-preview fx-preview-shell ticket-room" aria-label="An open ticket">
            <Choices slim hideLabel label="Seen by" value={viewer} options={viewers} onChange={setViewer} />
            <ul className="ticket-rooms">
                <li data-open={!inside || undefined}>
                    <span aria-hidden="true">#</span> general
                </li>
                <li
                    data-open={inside || undefined}
                    data-hidden={!inside || undefined}
                    aria-hidden={!inside || undefined}
                >
                    <span aria-hidden="true">#</span> ticket-12
                </li>
            </ul>
            <div data-pinged={(viewer === "team" && teamRoleIds.length > 0) || undefined}>
                <Stack shown={inside ? "ticket" : "general"}>
                    {{
                        ticket: (
                            <FluxerMessagePreview
                                message={message}
                                hideChrome
                                names={names}
                                samples={{ "user.mention": "@Alex" }}
                                warning=""
                            />
                        ),
                        general: (
                            <div className="fx-chat-stage">
                                <MemberMessage name="Mia">
                                    <FluxerMarkdown text="Anyone up for a match tonight?" />
                                </MemberMessage>
                                <MemberMessage name="Ben">
                                    <FluxerMarkdown text="Count me in" />
                                </MemberMessage>
                            </div>
                        ),
                    }}
                </Stack>
            </div>
        </section>
    )
}
