import { useEffect, useRef, useState, type ReactNode } from "react"
import type { RecoveryEntry } from "@neonflux/backend/dashboard-contracts"
import { capital } from "./change-table"
import { CopyInstruction } from "./copy-instruction"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps, SectionId } from "./dashboard-sections"
import { sectionLink, sectionNames } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { mentionText } from "./mentions"
import { problemText } from "./overview"
import { Empty } from "./page-parts"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"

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
    if (entry.section) return entry.section
    if (entry.source === "defcon") return "moderation"
    return entry.source === "roles" || entry.source === "removals" ? "reaction" : entry.source
}

// Only offer a complete check or reconciliation command. Keep alternatives, placeholders and manual changes in the instructions
function checkCommand(next: string) {
    return [
        /^!(?:ticket (?:show|reconcile)|publish (?:reconcile|status)) \d+/,
        /^!(?:verify|autorole|temprole|level|rolepicker|onboarding) reconcile \d+/,
        /^!roles reconcile [\w-]+ \d+/,
        /^!(?:event|publish schedule|milestone) (?:reconcile [\w-]+ \d+|status [\w-]+)/,
        /^!(?:giveaway show|mod recover|antinuke incident|suggest publication|(?:welcome(?: dm)?|goodbye) status) \d+/,
        /^!cleanup status <#\d+> messages/,
        /^!(?:lockdown status|defcon status|logs events list|health)/,
    ]
        .map((pattern) => pattern.exec(next)?.[0])
        .find((value) => value && /^(?:$|[,.](?: |$)| (?:shows|reads|names) )/.test(next.slice(value.length)))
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
        return <LoadProblem>More stopped role removals could not be loaded</LoadProblem>
    }
    if (!data) return <SectionSkeleton inline label="Loading…" />
    const entries = data.entries.filter((entry) => until === undefined || (entry.kind === "work" && entry.at! >= until))
    const next = data.nextRemovalsBefore
    return (
        <>
            {entries.length > 0 && <ul className="problems">{mapWithUniqueKeys(entries, row)}</ul>}
            {more && next !== undefined && (
                <button type="button" className="secondary" onClick={() => more(next)}>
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
    const renderRow = (entry: RecoveryEntry, _index: number, key: string) => {
        const section = recoverySection(entry),
            name = sectionNames[section]
        const row = (what: ReactNode, at: number | undefined, more?: ReactNode) => (
            <li key={key} className="problem">
                <div className="problem-text">
                    <strong>{what}</strong>
                    {at !== undefined && <small className="muted">{localTime(at)}</small>}
                    {more}
                </div>
                <a className="button secondary" {...sectionLink(section, sectionHref, openSection)}>
                    Open {name}
                </a>
            </li>
        )
        if (entry.kind === "feature") return row(`${name} is on but not set up yet`, undefined)
        if (entry.kind === "setup") return row(usage(problemText(entry.problem)), entry.at)
        // A command names a member by mention, which chat shows by name. The dashboard has no member names, so it shows the ID the command also takes
        const next = entry.next.replace(/<@!?(\d+)>/g, "$1")
        const check = checkCommand(next)
        return row(
            mentionText(entry.summary, catalog),
            entry.at,
            check ? (
                <>
                    {prefix ? (
                        <CopyInstruction key={prefix} text={usage(check)} label={`Copy ${usage(check)}`} />
                    ) : (
                        <p>
                            <code>{usage(check)}</code>
                        </p>
                    )}
                    {next.length > check.length && (
                        <p>{capital(mentionText(usage(next.slice(check.length)), catalog).replace(/^[,.\s]+/, ""))}</p>
                    )}
                </>
            ) : (
                <p>{mentionText(usage(next), catalog)}</p>
            ),
        )
    }
    const visibleEntries = data
        ? data.entries.filter(
              (entry) =>
                  first === undefined || entry.kind !== "work" || entry.source !== "removals" || entry.at! >= first,
          )
        : []
    // The pages that hold more problems than this list
    const cut = [
        ...new Set(
            visibleEntries.flatMap((entry) =>
                entry.kind === "work" && data?.cut?.includes(entry.source)
                    ? [sectionNames[recoverySection(entry)]]
                    : [],
            ),
        ),
    ]
    const hasRemovals = Boolean(data?.entries.some((entry) => entry.kind === "work" && entry.source === "removals"))
    const showRemovalPages = Boolean(
        data && data.entries.length > 0 && (hasRemovals || data.truncated) && pages.length > 0,
    )
    return (
        <>
            {error && <LoadProblem>The problems could not be loaded</LoadProblem>}
            {!data ? (
                !error && <SectionSkeleton inline label="Loading…" />
            ) : !visibleEntries.length && !showRemovalPages ? (
                <div role="status">
                    <Empty title="Everything works" />
                </div>
            ) : (
                <section className="panel sheet-stack" aria-labelledby="problems-title">
                    <h2 id="problems-title">
                        {data.truncated
                            ? "More than 100 things need a look"
                            : `${cut.length ? "At least " : ""}${visibleEntries.length} ${visibleEntries.length === 1 ? "thing needs" : "things need"} a look`}
                    </h2>
                    {cut.length > 0 && (
                        <p className="muted">
                            {new Intl.ListFormat("en").format(cut)} {cut.length === 1 ? "lists" : "list"} only the
                            newest ones. Others show up here once these are settled
                        </p>
                    )}
                    {visibleEntries.length > 0 && (
                        <ul className="problems">{mapWithUniqueKeys(visibleEntries, renderRow)}</ul>
                    )}
                    {data.nextRemovalsBefore !== undefined && !pages.length && (
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => appendPage(data.nextRemovalsBefore!)}
                        >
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
                                row={renderRow}
                                more={index === pages.length - 1 ? appendPage : undefined}
                            />
                        ))}
                </section>
            )}
        </>
    )
}
