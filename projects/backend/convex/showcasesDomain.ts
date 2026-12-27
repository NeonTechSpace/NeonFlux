import { Schema } from "effect"
import { Ids, Int } from "@neonflux/contracts/common"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    SHOWCASE_TAGS,
    SHOWCASE_TEXT,
    SHOWCASE_TITLE,
    showcasePicture,
    type ShowcaseOperation,
    type ShowcaseContent,
    type ShowcaseMemberOperation,
} from "@neonflux/contracts/showcases"
import { memberAccessOperation } from "./memberAccess.ts"
import { memberLinks, memberText, neutralMentions } from "./memberContent.ts"
import { decode, fail } from "./validation.ts"

// The feature name in the shared member access lists, and the job family of website requests
export const SHOWCASE_FEATURE = "showcase",
    SHOWCASE_FAMILY = "member-showcase"
// The member view shows a member's showcases in pages of this many
export const SHOWCASE_MEMBER_VIEW = 50

export function showcaseOperation(op: ShowcaseOperation, dashboard = false): ShowcaseOperation {
    return op.type === "settings" ? op : memberAccessOperation(op, dashboard)
}
// The website's request as sent. memberText and memberLinks then trim and check each field with the message the website shows
const createInput = Schema.Struct({
    type: Schema.Literal("create"),
    title: Schema.Unknown,
    text: Schema.Unknown,
    links: Schema.Unknown,
    tagIds: Schema.optionalKey(Ids(SHOWCASE_TAGS)),
})
const editInput = Schema.Struct({ ...createInput.fields, type: Schema.Literal("edit"), showcaseNo: Schema.Unknown })
const deleteInput = Schema.Struct({ type: Schema.Literal("delete"), showcaseNo: Schema.Unknown })
function showcaseContent(input: {
    title: unknown
    text: unknown
    links: unknown
    tagIds?: readonly string[]
}): ShowcaseContent & { tagIds?: string[] } {
    return {
        title: memberText(input.title, SHOWCASE_TITLE, "The title"),
        text: memberText(input.text, SHOWCASE_TEXT, "The text", { multiline: true }),
        links: memberLinks(input.links),
        ...(input.tagIds ? { tagIds: [...new Set(input.tagIds)] } : {}),
    }
}
export function showcaseMemberOperation(value: unknown): ShowcaseMemberOperation {
    const input = decode(Schema.Record(Schema.String, Schema.Unknown), value)
    if (input.type === "create")
        return { type: "create", ...showcaseContent(decode(createInput, input, "Invalid publishing input")) }
    if (input.type === "edit") {
        const edit = decode(editInput, input, "Invalid publishing input")
        return { type: "edit", showcaseNo: decode(Int(1), edit.showcaseNo), ...showcaseContent(edit) }
    }
    if (input.type === "look") return { type: "look" }
    if (input.type === "delete")
        return {
            type: "delete",
            showcaseNo: decode(Int(1), decode(deleteInput, input, "Invalid publishing input").showcaseNo),
        }
    fail(400, "Unsupported showcase request")
}
/** What automod reads: the title, the text and the links */
export const showcaseText = (content: ShowcaseContent) => [content.title, content.text, ...content.links].join("\n")
/** The bot's post: An embed with the member's name, the title, the text, the picture and the other links, without mentions. NeonFlux never opens a link */
export function renderShowcase(content: ShowcaseContent, userName: string): PublishingContent {
    const image = showcasePicture(content.links)
    return {
        content: "",
        embed: {
            title: neutralMentions(content.title),
            description: [neutralMentions(content.text), ...content.links.filter((link) => link !== image)].join(
                "\n\n",
            ),
            author: { name: neutralMentions(userName) },
            ...(image ? { image: { url: image } } : {}),
        },
    }
}
// A name in the text of a message, where Markdown and links would work, unlike in an embed's author line
const plainName = (name: string) =>
    neutralMentions(name.replace(/[\\*_`~|<>[\]()]/g, "\\$&").replaceAll("://", ":\u200b//"))
/**
 * The bot's post in a forum or media channel, whose own title is the showcase's: The text, the links without a preview and who made it as a
 * plain message, since a gallery shows the start of that on the card. The embed only carries the picture, until the bot attaches it as a file.
 * What is too long for a message goes into the embed of other channels
 */
export function renderShowcasePost(content: ShowcaseContent, userName: string): PublishingContent {
    const image = showcasePicture(content.links),
        links = content.links.filter((link) => link !== image)
    const text = [
        neutralMentions(content.text),
        links.map((link) => `<${link}>`).join("\n"),
        `-# By ${plainName(userName)}`,
    ]
        .filter(Boolean)
        .join("\n\n")
    return text.length > 2000
        ? renderShowcase(content, userName)
        : { content: text, ...(image ? { embed: { image: { url: image } } } : {}) }
}
