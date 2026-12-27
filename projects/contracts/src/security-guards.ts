import { UserFlags, snowflakes } from "@neontechspace/fluxerly/core"

// Pure, zero-dependency security detectors shared by bot, backend and evals:
// invisible-character stripping, lookalike names, attachment extension guard and alt-account join risk evaluation

const SEVEN_DAYS_MS = 7 * 86400000

/** Fluxer public account flag bits relevant to automated abuse signals */
export const USER_FLAG_SPAMMER = UserFlags.Spammer

/** Whether a UTF-16 code unit is an invisible, soft-hyphen, variation-selector or bidi formatting character */
function isInvisibleCodeUnit(code: number): boolean {
    return (
        code === 0x00ad ||
        code === 0x034f ||
        code === 0x061c ||
        code === 0x115f ||
        code === 0x1160 ||
        code === 0x17b4 ||
        code === 0x17b5 ||
        code === 0x180e ||
        (code >= 0x200b && code <= 0x200f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2060 && code <= 0x206f) ||
        (code >= 0xfe00 && code <= 0xfe0f) ||
        code === 0xfeff
    )
}

/** Strips invisible zero-width and direction-override characters that can split words or hide impersonation */
export function stripInvisible(text: string): string {
    let first = -1
    for (let index = 0; index < text.length; index++) {
        if (isInvisibleCodeUnit(text.charCodeAt(index))) {
            first = index
            break
        }
    }
    if (first < 0) return text
    let out = text.slice(0, first)
    for (let index = first + 1; index < text.length; index++) {
        if (!isInvisibleCodeUnit(text.charCodeAt(index))) out += text[index]
    }
    return out
}

/** Whether text carries invisible or bidi override characters often used to spoof handles */
export function hasInvisibleChars(text: string): boolean {
    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index)
        if (
            (code >= 0x200b && code <= 0x200f) ||
            (code >= 0x202a && code <= 0x202e) ||
            (code >= 0x2060 && code <= 0x206f) ||
            code === 0xfeff
        ) {
            return true
        }
    }
    return false
}

/** High-risk executable, script and disk-image extensions blocked by default in attachments rules */
export const DANGEROUS_ATTACHMENT_EXTENSIONS = [
    "exe",
    "scr",
    "bat",
    "cmd",
    "ps1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "msi",
    "msp",
    "com",
    "pif",
    "cpl",
    "hta",
    "lnk",
    "jar",
    "apk",
    "dmg",
    "pkg",
    "iso",
    "img",
    "dll",
    "reg",
] as const

const builtInDangerousExtensions = new Set<string>(DANGEROUS_ATTACHMENT_EXTENSIONS)
const EXTENSION_PATTERN = /^[a-z0-9]{1,16}$/

// Fluxer's own invite links: fluxer.gg/code, and /invite/code on its app and website
const FLUXER_INVITE =
    /(?<![\w.-])(?:https?:\/\/)?(?:fluxer\.gg(?:\/invite)?|(?:(?:web|canary|web\.canary)\.)?fluxer\.(?:app|com)\/invite)\/([a-z0-9-]{2,32})(?![\w-])/gi
/** The different codes of the Fluxer invite links in a text */
export const fluxerInviteCodes = (text: string) => [
    ...new Set([...text.matchAll(FLUXER_INVITE)].map((match) => match[1]!)),
]
/** A text without the Fluxer invite links that carry one of these codes */
export const withoutInvites = (text: string, codes: readonly string[]) =>
    codes.length ? text.replace(FLUXER_INVITE, (link, code: string) => (codes.includes(code) ? " " : link)) : text

/** Normalizes a configured attachment extension pattern by removing leading dots and whitespace */
export function normalizeAttachmentExtension(pattern: string): string {
    return stripInvisible(pattern).trim().replace(/^\.+/, "").toLowerCase()
}

/** Whether a pattern is a valid file extension such as exe, .zip or tar */
export function isValidAttachmentExtension(pattern: string): boolean {
    return EXTENSION_PATTERN.test(normalizeAttachmentExtension(pattern))
}

/** Extracts the final lowercase extension of a filename, resisting trailing dots, spaces and invisible characters */
export function attachmentExtension(filename: string): string | undefined {
    const clean = stripInvisible(filename)
        .trim()
        .replace(/[. ]+$/g, "")
    const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"))
    const base = slash >= 0 ? clean.slice(slash + 1) : clean
    const dot = base.lastIndexOf(".")
    if (dot <= 0 || dot >= base.length - 1) return undefined
    const ext = base.slice(dot + 1).toLowerCase()
    return EXTENSION_PATTERN.test(ext) ? ext : undefined
}

/**
 * Whether any attachment matches an attachments automod rule. Block mode blocks the built-in dangerous
 * extensions plus any listed extensions. Allow mode allows only the listed extensions
 */
export function matchesAttachmentRule(
    attachments: readonly { readonly filename: string }[],
    patterns: readonly string[],
    mode: "block" | "allow",
): boolean {
    if (!attachments.length) return false
    const listed = new Set(patterns.map(normalizeAttachmentExtension).filter((ext) => EXTENSION_PATTERN.test(ext)))
    if (mode === "allow") {
        if (!listed.size) return false
        return attachments.some((item) => {
            const ext = attachmentExtension(item.filename)
            return !ext || !listed.has(ext)
        })
    }
    return attachments.some((item) => {
        const ext = attachmentExtension(item.filename)
        return ext !== undefined && (builtInDangerousExtensions.has(ext) || listed.has(ext))
    })
}

/** Extracts a Fluxer snowflake's creation timestamp in milliseconds, or undefined when the ID is malformed */
export function snowflakeCreatedAt(id: string): number | undefined {
    if (!/^[1-9]\d{0,18}$/.test(id)) return undefined
    const parsed = snowflakes.tryCreatedAt(id)
    if (!parsed.ok) return undefined
    const created = parsed.value.getTime()
    return Number.isSafeInteger(created) ? created : undefined
}

// Characters that look alike in member names, each folded to the Latin letter it imitates. Accents are removed first,
// so this list holds only lookalikes that Unicode normalization keeps apart
const lookalikes: Record<string, string> = {
    "0": "o",
    "1": "l",
    "!": "l",
    "|": "l",
    i: "l",
    "3": "e",
    "4": "a",
    "@": "a",
    "5": "s",
    $: "s",
    "7": "t",
    "8": "b",
    "9": "g",
    а: "a",
    е: "e",
    о: "o",
    р: "p",
    с: "c",
    у: "y",
    х: "x",
    і: "l",
    ј: "j",
    ѕ: "s",
    ԁ: "d",
    к: "k",
    м: "m",
    т: "t",
    в: "b",
    н: "h",
    α: "a",
    β: "b",
    ε: "e",
    ι: "l",
    κ: "k",
    ν: "v",
    ο: "o",
    ρ: "p",
    τ: "t",
    υ: "u",
    χ: "x",
    // Latin small capitals
    ᴀ: "a",
    ʙ: "b",
    ᴄ: "c",
    ᴅ: "d",
    ᴇ: "e",
    ꜰ: "f",
    ɢ: "g",
    ʜ: "h",
    ɪ: "l",
    ᴊ: "j",
    ᴋ: "k",
    ʟ: "l",
    ᴍ: "m",
    ɴ: "n",
    ᴏ: "o",
    ᴘ: "p",
    ꞯ: "q",
    ʀ: "r",
    ꜱ: "s",
    ᴛ: "t",
    ᴜ: "u",
    ᴠ: "v",
    ᴡ: "w",
    ʏ: "y",
    ᴢ: "z",
}

/** A name reduced to what it looks like: invisible characters, compatibility forms and accents removed, lowercase, lookalikes folded and only letters and digits kept */
export function nameSkeleton(name: string): string {
    // oxlint-disable-next-line typescript/no-misused-spread -- Lookalikes fold one code point at a time
    const folded = [...stripInvisible(name).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()]
        .map((char) => lookalikes[char] ?? char)
        .join("")
    // rn and vv read as m and w in many fonts
    return folded
        .replace(/[^\p{L}\p{N}]/gu, "")
        .replace(/rn/g, "m")
        .replace(/vv/g, "w")
}

/** Compare whole parts before punctuation is removed, so a name inside a longer word stays distinct */
const hasNamePart = (name: string, skeleton: string) =>
    stripInvisible(name)
        .split(/[^\p{L}\p{N}\p{M}]+/u)
        .some((part) => nameSkeleton(part) === skeleton)

/** Changed, added or removed characters between two strings, where swapping two neighboring characters counts as one */
function editDistance(left: string, right: string) {
    const rows = Array.from({ length: left.length + 1 }, (_, row) =>
        Array.from({ length: right.length + 1 }, (_, column) => (row ? (column ? 0 : row) : column)),
    )
    for (let row = 1; row <= left.length; row++)
        for (let column = 1; column <= right.length; column++) {
            const cost = left[row - 1] === right[column - 1] ? 0 : 1
            rows[row]![column] = Math.min(
                rows[row - 1]![column]! + 1,
                rows[row]![column - 1]! + 1,
                rows[row - 1]![column - 1]! + cost,
            )
            if (row > 1 && column > 1 && left[row - 1] === right[column - 2] && left[row - 2] === right[column - 1])
                rows[row]![column] = Math.min(rows[row]![column]!, rows[row - 2]![column - 2]! + 1)
        }
    return rows[left.length]![right.length]!
}

/**
 * Whether two names look alike. Names of fewer than three characters never match. The same skeleton always matches, one
 * edit matches names of at least five characters and two edits names of at least ten, so short common names stay quiet.
 * A name of at least five characters also matches a whole part of the other name separated by spaces or symbols
 */
export function namesLookAlike(left: string, right: string): boolean {
    const a = nameSkeleton(left),
        b = nameSkeleton(right),
        shorter = Math.min(a.length, b.length)
    if (shorter < 3) return false
    if (a === b) return true
    if (shorter >= 5 && (hasNamePart(left, b) || hasNamePart(right, a))) return true
    const limit = shorter >= 10 ? 2 : shorter >= 5 ? 1 : 0
    return limit > 0 && Math.abs(a.length - b.length) <= limit && editDistance(a, b) <= limit
}

const lureBrands = new Set(["fluxer", "discord", "steam", "nitro"])
const lureAuthorities = new Set([
    "support",
    "staff",
    "official",
    "security",
    "verify",
    "verification",
    "gift",
    "gifts",
    "giveaway",
    "drop",
    "claim",
    "admin",
    "moderator",
    "helpdesk",
    "recovery",
    "trust",
    "safety",
])
const harmlessHandleWords = new Set([
    "bot",
    "dev",
    "sdk",
    "api",
    "fan",
    "club",
    "meme",
    "memes",
    "gamer",
    "gaming",
    "art",
    "music",
    "news",
    "tracker",
    "helper",
])
const throwawayPrefix =
    /^(?:user|member|guest|account|fluxer|test|raid|alt|bot|spam|temp|burner|throwaway)[._-]?\d{6,}$/i
const tenDigits = /\d{10,}/

function isLureHandle(name: string): boolean {
    const clean = stripInvisible(name).normalize("NFKD").replace(/\p{M}/gu, "")
    const rawTokens = clean
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    if (!rawTokens.length) return false
    const tokens = rawTokens.map((token) =>
        // oxlint-disable-next-line typescript/no-misused-spread -- Fold leetspeak digits one code point at a time
        [...token]
            .map((char) =>
                char === "0"
                    ? "o"
                    : char === "1"
                      ? "i"
                      : char === "3"
                        ? "e"
                        : char === "4"
                          ? "a"
                          : char === "5"
                            ? "s"
                            : char,
            )
            .join(""),
    )
    if (tokens.some((token) => harmlessHandleWords.has(token))) return false
    const hasBrand = tokens.some((token) => lureBrands.has(token))
    const hasAuthority = tokens.some((token) => lureAuthorities.has(token))
    if (hasBrand && hasAuthority) return true
    const joined = tokens.join("")
    for (const brand of lureBrands) {
        if (!joined.includes(brand)) continue
        for (const authority of lureAuthorities) {
            if (joined === `${brand}${authority}` || joined === `${authority}${brand}`) return true
        }
    }
    return false
}

function isRandomGibberishUsername(username: string): boolean {
    if (!/^[A-Za-z0-9]{12,32}$/.test(username)) return false
    let upper = 0,
        lower = 0,
        digits = 0,
        vowels = 0,
        transitions = 0,
        prev = ""
    for (const char of username) {
        const cls = char >= "A" && char <= "Z" ? "U" : char >= "a" && char <= "z" ? "L" : "D"
        if (cls === "U") upper++
        else if (cls === "L") lower++
        else digits++
        if ("aeiouAEIOU".includes(char)) vowels++
        if (prev && prev !== cls) transitions++
        prev = cls
    }
    const letters = upper + lower
    return (
        upper >= 2 && lower >= 2 && digits >= 3 && letters >= 6 && transitions >= 6 && vowels <= Math.floor(letters / 5)
    )
}

/**
 * Checks a joining account's username and global display name for high-confidence automated or spoofed patterns.
 * Throwaway and random-gibberish patterns only apply when the account is recent or has a default avatar
 */
export function suspiciousHandleReason(
    username: string,
    displayName: string | null | undefined,
    recentOrDefaultAvatar: boolean,
): string | null {
    const names = [username, ...(displayName ? [displayName] : [])]
    if (names.some(hasInvisibleChars)) return "Handle contains hidden or direction-override characters"
    if (names.some(isLureHandle)) return "Handle matches a common support or giveaway lure pattern"
    if (recentOrDefaultAvatar) {
        const clean = stripInvisible(username).trim()
        if (throwawayPrefix.test(clean) || tenDigits.test(clean)) return "Handle matches an automated throwaway pattern"
        if (isRandomGibberishUsername(clean)) return "Handle matches a random generated pattern"
    }
    return null
}

export interface AltGuardPolicy {
    readonly altGuardEnabled: boolean
    readonly altMinAccountAgeHours: number
    readonly altRequireAvatar: boolean
    readonly altFlagSpammer: boolean
    readonly altBanEvaderNames: boolean
    readonly altSuspiciousNames: boolean
    readonly altAction: "log" | "quarantine" | "jail"
    readonly altQuarantineSeconds: number
}

export interface AltGuardInput {
    readonly userId: string
    readonly joinedAt: number
    readonly accountCreatedAt?: number
    readonly username: string
    readonly displayName?: string | null
    readonly hasAvatar: boolean
    readonly flags: number
    readonly recentBannedNames?: readonly string[]
}

export interface AltGuardVerdict {
    readonly flagged: boolean
    readonly severity: "none" | "medium" | "high"
    readonly reasons: string[]
}

/** Evaluates a joining member using only server-local and zero-REST Fluxer signals */
export function evaluateAltRisk(input: AltGuardInput, policy: AltGuardPolicy): AltGuardVerdict {
    if (!policy.altGuardEnabled) return { flagged: false, severity: "none", reasons: [] }
    const reasons: string[] = []
    let high = false

    if (policy.altFlagSpammer && (input.flags & USER_FLAG_SPAMMER) !== 0) {
        reasons.push("Fluxer spammer flag")
        high = true
    }

    const createdAt = input.accountCreatedAt ?? snowflakeCreatedAt(input.userId)
    const accountAgeMs = createdAt !== undefined ? Math.max(0, input.joinedAt - createdAt) : undefined
    if (policy.altMinAccountAgeHours > 0 && accountAgeMs !== undefined) {
        const minMs = policy.altMinAccountAgeHours * 3600000
        if (accountAgeMs < minMs) {
            reasons.push(`Account younger than ${policy.altMinAccountAgeHours}h`)
            if (accountAgeMs < 3600000) high = true
        }
    }

    if (policy.altRequireAvatar && !input.hasAvatar) reasons.push("Default avatar")

    if (policy.altBanEvaderNames && input.recentBannedNames?.length) {
        const candidates = [input.username, ...(input.displayName ? [input.displayName] : [])].filter(
            (name) => nameSkeleton(name).length >= 5,
        )
        const matched = candidates.some((candidate) =>
            input.recentBannedNames!.some(
                (banned) => nameSkeleton(banned).length >= 5 && namesLookAlike(candidate, banned),
            ),
        )
        if (matched) {
            reasons.push("Name resembles a recently banned or jailed account")
            high = true
        }
    }

    if (policy.altSuspiciousNames) {
        const recentOrDefault = !input.hasAvatar || (accountAgeMs !== undefined && accountAgeMs < SEVEN_DAYS_MS)
        const handleReason = suspiciousHandleReason(input.username, input.displayName, recentOrDefault)
        if (handleReason) {
            reasons.push(handleReason)
            if (handleReason.includes("lure") || handleReason.includes("hidden")) high = true
        }
    }

    return {
        flagged: reasons.length > 0,
        severity: high ? "high" : reasons.length > 0 ? "medium" : "none",
        reasons,
    }
}
