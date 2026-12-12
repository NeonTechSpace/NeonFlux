import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import type { RecoveryEntry } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps, SectionId } from "./dashboard-sections"
import { sectionLink, sectionNames } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { mentionText } from "./mentions"
import { problemText } from "./overview"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"

const when = (at: number | undefined) => (at === undefined ? "Now" : localTime(at))

function recoverySection(entry: RecoveryEntry): SectionId {
    if (entry.kind === "feature") return entry.feature
    if (entry.kind === "setup") {
        const problem = entry.problem
        if ("feature" in problem) return problem.feature
        switch (problem.kind) {
            case "gateway":
                return "overview"
            case "verification-bypass":
                return "verification"
            case "rights-limits":
                return "rights"
            case "antinuke-rank":
                return "antinuke"
            case "security-log-public":
                return "logs"
            case "dangerous-role":
                return "overview"
            case "staff-permissions":
                return "moderation"
        }
    }
    if (entry.source === "defcon") return "moderation"
    if (entry.source === "roles" || entry.source === "removals") {
        if (entry.next.includes("!autorole ")) return "autorole"
        if (entry.next.includes("!verify ")) return "verification"
        if (entry.next.includes("!level ")) return "leveling"
        if (entry.next.includes("!rolepicker ")) return "rolepicker"
        if (entry.next.includes("!temprole ")) return "temproles"
        if (entry.next.includes("!roles ")) return "reaction"
        return "onboarding"
    }
    return entry.source
}

// Only offer a complete check or reconciliation command. Keep alternatives, placeholders and manual changes in the instructions
function checkCommand(next: string) {
    return [
        /^!(?:ticket (?:show|reconcile)|publish (?:reconcile|status)) \d+/,
        /^!(?:verify|autorole|temprole|level|rolepicker) reconcile \d+/,
        /^!roles reconcile [\w-]+ \d+/,
        /^!(?:event|publish schedule|milestone) (?:reconcile [\w-]+ \d+|status [\w-]+)/,
        /^!(?:giveaway show|mod recover|antinuke incident|suggest publication|(?:welcome(?: dm)?|goodbye) status) \d+/,
        /^!cleanup status <#\d+> messages/,
        /^!(?:lockdown status|defcon status|logs events list|health)/,
    ]
        .map((pattern) => pattern.exec(next)?.[0])
        .find((value) => value && /^(?:$|[,.](?: |$)| (?:shows|reads|names) )/.test(next.slice(value.length)))
}

function CopyCheck({ command }: { command: string }) {
    const [status, setStatus] = useState("")
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(command)
            setStatus("Copied")
        } catch {
            setStatus("Select the command to copy it manually")
        }
    }
    return (
        <>
            <button type="button" className="secondary" aria-label={`Copy ${command}`} onClick={copy}>
                Copy command
            </button>
            <span role="status">{status}</span>
        </>
    )
}

function baseEntryKey(entry: RecoveryEntry): string {
    if (entry.kind === "feature") return `feature:${entry.feature}`
    if (entry.kind === "setup") return `setup:${entry.at}:${entry.problem.kind}:${problemText(entry.problem)}`
    return `work:${entry.source}:${entry.at ?? "now"}:${entry.summary}:${entry.next}`
}

function mapWithUniqueKeys(
    entries: readonly RecoveryEntry[],
    render: (entry: RecoveryEntry, index: number, key: string) => ReactNode,
): ReactNode[] {
    const counts = new Map<string, number>()
    return entries.map((entry, index) => {
        const base = baseEntryKey(entry)
        const seen = counts.get(base) ?? 0
        counts.set(base, seen + 1)
        const key = seen === 0 ? base : `${base}#${seen}`
        return render(entry, index, key)
    })
}

// Stopped role removals past the inbox's newest 10, one page before a cursor. A page shows only removals that started from until on,
// since the next page lists the older ones, so a resolved removal never shows one twice
function RemovalPage({
    client,
    sessionToken,
    serverId,
    before,
    until,
    row,
    more,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId"> & {
    before: number
    until: number | undefined
    row: (entry: RecoveryEntry, index: number, key: string) => ReactNode
    more: ((next: number) => void) | undefined
}) {
    const { data, error } = useLiveQuery(client, dashboardApi.recovery, {
        sessionToken,
        serverId,
        removalsBefore: before,
    })
    if (error) {
        return (
            <p className="notice error" role="alert">
                More stopped role removals could not be loaded. Refresh your sign-in or check your server permission
            </p>
        )
    }
    if (!data) return <SectionSkeleton inline variant="compact" label="Loading…" />
    const entries = data.entries.filter((entry) => until === undefined || (entry.kind === "work" && entry.at! >= until))
    const next = data.nextRemovalsBefore
    return (
        <>
            {entries.length > 0 && <ul className="request-list">{mapWithUniqueKeys(entries, row)}</ul>}
            {more && next !== undefined && (
                <button type="button" onClick={() => more(next)}>
                    Show more stopped role removals
                </button>
            )}
        </>
    )
}

/** Failed, stuck or uncertain work, features that are on but cannot act and the latest permission check's problems, each with its next step */
export function RecoverySection({ client, sessionToken, serverId, catalog, sectionHref, openSection }: SectionProps) {
    const inbox = useLiveQuery(client, dashboardApi.recovery, { sessionToken, serverId })
    const data = inbox.current ? inbox.data : undefined,
        error = inbox.error
    const general = useLiveQuery(client, dashboardApi.general, { sessionToken, serverId })
    const prefix = general.current ? general.data?.prefix : undefined
    const usage = (text: string) => text.replace(/(?<![\w!])!(?=[a-z])/g, () => prefix ?? "!")
    // Where each further page of stopped role removals starts, in the order they were opened
    const [pages, setPages] = useState<number[]>([])
    const scopeKey = `${sessionIdentity(sessionToken)}:${serverId}`
    const prevScopeRef = useRef(scopeKey)
    useEffect(() => {
        if (prevScopeRef.current === scopeKey) return
        prevScopeRef.current = scopeKey
        setPages([])
    }, [scopeKey])
    const appendPage = (next: number) => setPages((prev) => (prev.includes(next) ? prev : [...prev, next]))
    const first = pages[0]
    const renderRow = (entry: RecoveryEntry, index: number, key: string, staggered = false) => {
        const itemProps = staggered
            ? { className: "recovery-row", style: { "--i": index } as CSSProperties }
            : undefined
        const section = recoverySection(entry)
        const link = <a {...sectionLink(section, sectionHref, openSection)}>Open {sectionNames[section]}</a>
        if (entry.kind === "feature")
            return (
                <li key={key} {...itemProps}>
                    <strong>Now</strong>: {sectionNames[entry.feature]} is on but needs setup, such as a channel or a
                    first entry. {link}
                </li>
            )
        if (entry.kind === "setup")
            return (
                <li key={key} {...itemProps}>
                    <strong>{when(entry.at)}</strong>, permission check: {usage(problemText(entry.problem))} {link}
                </li>
            )
        // A command names a member by mention, which chat shows by name. The dashboard has no member names, so it shows the ID the command also takes
        const next = entry.next.replace(/<@!?(\d+)>/g, "$1")
        const check = checkCommand(next)
        return (
            <li key={key} {...itemProps}>
                <strong>{when(entry.at)}</strong>: {mentionText(entry.summary, catalog)}
                <br />
                <span className="muted">
                    Next:{" "}
                    {check ? (
                        <>
                            <code>{usage(check)}</code>
                            {mentionText(usage(next.slice(check.length)), catalog)}
                        </>
                    ) : (
                        mentionText(usage(next), catalog)
                    )}
                </span>
                <div className="actions">
                    {link}
                    {check && prefix && <CopyCheck key={prefix} command={usage(check)} />}
                </div>
            </li>
        )
    }
    const visibleEntries = data
        ? data.entries.filter(
              (entry) =>
                  first === undefined || entry.kind !== "work" || entry.source !== "removals" || entry.at! >= first,
          )
        : []
    const hasRemovals = Boolean(data?.entries.some((entry) => entry.kind === "work" && entry.source === "removals"))
    const showRemovalPages = Boolean(
        data && data.entries.length > 0 && (hasRemovals || data.truncated) && pages.length > 0,
    )
    return (
        <section className="panel" aria-labelledby="recovery-title">
            <h2 id="recovery-title">Recovery inbox</h2>
            <p className="muted">
                Failed or stalled actions, features that need setup, and recent permission problems. Run{" "}
                <code>{usage("!recovery")}</code> in chat for the same list. Check unconfirmed actions in Fluxer to
                avoid duplicates
            </p>
            {error && (
                <p className="notice error" role="alert">
                    The recovery inbox is unavailable. Refresh your sign-in or check your server permission
                </p>
            )}
            {!data ? (
                !error && <SectionSkeleton inline variant="table" label="Loading…" />
            ) : visibleEntries.length > 0 ? (
                <ul className="request-list">
                    {mapWithUniqueKeys(visibleEntries, (entry, index, key) => renderRow(entry, index, key))}
                </ul>
            ) : !showRemovalPages ? (
                <p role="status">Nothing needs attention</p>
            ) : null}
            {data?.truncated && <p className="muted">More entries exist than the 100 shown. Resolve these first</p>}
            {data?.nextRemovalsBefore !== undefined && !pages.length && (
                <button type="button" onClick={() => appendPage(data.nextRemovalsBefore!)}>
                    Show more stopped role removals
                </button>
            )}
            {showRemovalPages && <h3>More stopped role removals</h3>}
            {showRemovalPages &&
                pages.map((before, index) => (
                    <RemovalPage
                        key={before}
                        client={client}
                        sessionToken={sessionToken}
                        serverId={serverId}
                        before={before}
                        until={pages[index + 1]}
                        row={(entry, itemIndex, key) => renderRow(entry, itemIndex, key, true)}
                        more={index === pages.length - 1 ? appendPage : undefined}
                    />
                ))}
        </section>
    )
}
