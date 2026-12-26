import { Schema } from "effect"

// Building blocks for the contracts between the bot and the backend. Each data shape is written once, the backend decodes
// requests with it and the bot decodes answers with it

const MAX_ID = 9223372036854775807n

/** Whether a value is a Fluxer ID: a positive 64-bit integer in decimal */
export const isId = (value: unknown): value is string =>
    typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= MAX_ID
/** Whether a value is a stored item name: 1 to 32 lowercase letters, digits, _ or -, starting with a letter or digit */
export const isName = (value: unknown): value is string =>
    typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value)
/** Whether a value is a bot-generated token, such as a moderation action ID */
export const isToken = (value: unknown): value is string =>
    typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
/** The start of text, up to max code units, without half an emoji at the cut. Fluxer answers half a character with a 503 page */
export const cutText = (value: string, max: number) => value.slice(0, Math.max(0, max)).replace(/\p{Cs}$/u, "")
/** Text without form feeds, right-to-left overrides and surrounding space, which Fluxer removes from names */
export const visibleText = (value: string) => value.replace(/[\u000c\u202e]/g, "").trim()
/** Whether text has something left once form feeds, right-to-left overrides and surrounding space are removed */
export const hasText = (value: string) => visibleText(value) !== ""

export const Id = Schema.String.check(Schema.makeFilter(isId))
export const ServerId = Id.pipe(Schema.brand("ServerId"))
export type ServerId = typeof ServerId.Type
export const ChannelId = Id.pipe(Schema.brand("ChannelId"))
export type ChannelId = typeof ChannelId.Type
export const UserId = Id.pipe(Schema.brand("UserId"))
export type UserId = typeof UserId.Type
export const RoleId = Id.pipe(Schema.brand("RoleId"))
export type RoleId = typeof RoleId.Type
export const MessageId = Id.pipe(Schema.brand("MessageId"))
export type MessageId = typeof MessageId.Type
/** A Fluxer invite code as staff see and type it: 1 to 64 letters, digits, _ or - */
export const InviteCode = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/))
/** A safe integer from min to max */
export const Int = (min = 0, max = Number.MAX_SAFE_INTEGER) =>
    Schema.Finite.check(
        Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= min && value <= max),
    )
/** Unix milliseconds */
export const Millis = Int()
/** A mutable list of at most max items */
export const List = <S extends Schema.Top>(item: S, max: number) =>
    Schema.mutable(Schema.Array(item)).check(Schema.isMaxLength(max))
export const Ids = (max: number) => List(Id, max)
/** Up to max characters */
export const Str = (max: number) => Schema.String.check(Schema.isMaxLength(max))
/** 1 to max characters with something besides space and invisible formatting */
export const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max), Schema.makeFilter(hasText))
// Control characters, text direction marks and the byte order mark, which nobody sees
const hidden = (code: number) =>
    code < 32 ||
    code === 127 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
/** One line of 1 to max characters without surrounding space and without control or text direction characters */
export const PlainLine = (max: number) =>
    Str(max).check(
        Schema.isMinLength(1),
        Schema.makeFilter(
            // oxlint-disable-next-line typescript/no-misused-spread -- Each hidden character is one code point
            (value: string) => value === value.trim() && ![...value].some((char) => hidden(char.codePointAt(0)!)),
        ),
    )
/** The most characters of a title, the name a person typed for something whose stored name is only for commands */
export const TITLE_LENGTH = 64
export const Title = PlainLine(TITLE_LENGTH)
/** An opaque page cursor. Convex cursors can be several hundred characters long */
export const Cursor = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16384))
/** A bot-generated token, see isToken */
export const Token = Schema.String.check(Schema.makeFilter(isToken))
/** A stored name, see isName */
export const Name = Schema.String.check(Schema.makeFilter(isName))
/** A name as a member types it. The backend stores it trimmed and in lowercase */
export const NameInput = Schema.String.check(Schema.makeFilter((value: string) => isName(value.trim().toLowerCase())))
/** A permission bitfield in decimal, at most 64 bits */
export const PermissionBits = Schema.String.check(
    Schema.makeFilter((value: string) => /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= 18446744073709551615n),
)
/** An ISO 8601 timestamp with a zone, as Fluxer reports join and timeout times */
export const IsoTime = Schema.String.check(
    Schema.makeFilter(
        (value: string) =>
            value.length <= 64 &&
            /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
            Number.isFinite(Date.parse(value)),
    ),
)

/** Fluxer's channel limit per server, which counts categories, forums and media channels but not threads */
export const STRUCTURE_CHANNELS = 500
/** Fluxer's role limit per server, so a list of a server's roles never needs to be longer */
export const SERVER_ROLES = 250

/**
 * The server a native read came from. The backend matches every originServerId in a request to the request's server before
 * any feature code runs, see requireOrigin in backend/convex/serverScope.ts
 */
export const origin = { originServerId: Schema.optionalKey(Schema.String) }
/**
 * Where a value first fails a schema, refusing unknown keys, or undefined when it passes. For forms outside Effect, such as the
 * website's, which validate with the shared schemas and name the field to fix in their own words
 */
export function issuePath(
    schema: Schema.ConstraintDecoder<unknown>,
    value: unknown,
): ReadonlyArray<PropertyKey> | undefined {
    const result = Schema.toStandardSchemaV1(schema, { parseOptions: { onExcessProperty: "error" } })[
        "~standard"
    ].validate(value)
    if (result instanceof Promise) throw new Error("Forms need a synchronous schema")
    const issue = result.issues?.[0]
    return issue && (issue.path ?? []).map((segment) => (typeof segment === "object" ? segment.key : segment))
}
