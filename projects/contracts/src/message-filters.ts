import { deceptiveLink, protectedDomains } from "./deceptive-links.ts"
import { domainMatches, domains, foldWords, wordMatches } from "./message-text.ts"
import type { AutomodRule } from "./moderation.ts"
import { normalizeAttachmentExtension, withoutInvites } from "./security-guards.ts"

/** An entry of a filter's list as it is kept and compared */
export const filterPattern = (pattern: string, type?: AutomodRule["type"]) =>
    type === "attachments" ? normalizeAttachmentExtension(pattern) : pattern.trim().toLowerCase()

/** The filters that judge the text of one message alone: Words, websites, invites and deceptive links */
export const textFilters: readonly AutomodRule["type"][] = ["words", "domains", "invites", "deceptive-links"]
/**
 * Whether such a filter catches a text. The backend decides with it, and the dashboard shows the same answer before a filter is saved.
 * ownInvites are the codes in the text that lead to the server itself
 */
export function textMatches(
    rule: Pick<AutomodRule, "type" | "patterns" | "domainMode">,
    content: string,
    ownInvites: readonly string[] = [],
) {
    if (rule.type === "deceptive-links") return deceptiveLink(content, [...protectedDomains, ...rule.patterns])
    if (rule.type === "words") {
        const folded = foldWords(content)
        return rule.patterns.some((pattern) => wordMatches(folded, pattern))
    }
    if (rule.type === "invites") {
        const others = withoutInvites(content, ownInvites).toLowerCase()
        return rule.patterns.some((pattern) => others.includes(pattern))
    }
    if (rule.type !== "domains") return false
    return rule.domainMode === "allow"
        ? domains(content).some((host) => !domainMatches([host], rule.patterns))
        : domainMatches(domains(content), rule.patterns)
}
