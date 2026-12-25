/** What a member asked for that still waits or did not work. What worked shows in the page itself. requests come newest first */
export function MemberRequests<O>({
    requests,
    label,
}: {
    requests: readonly {
        id: string
        operation: O
        state: "queued" | "applied" | "failed"
        error?: string
        unconfirmed?: boolean
    }[]
    label: (operation: O) => string
}) {
    // A request that was made again since speaks for itself
    const latest = new Map<string, (typeof requests)[number]>()
    for (const row of requests) if (!latest.has(label(row.operation))) latest.set(label(row.operation), row)
    const open = [...latest].filter(([, row]) => row.state !== "applied" || row.unconfirmed)
    if (!open.length) return null
    return (
        <ul className="panel request-list" aria-label="Not done yet">
            {open.map(([name, row]) => (
                <li key={row.id}>
                    <strong>{name}</strong>
                    <span className="muted">
                        {row.unconfirmed
                            ? "Fluxer did not confirm it"
                            : row.state === "queued"
                              ? "Waiting for the bot"
                              : "Did not work"}
                    </span>
                    {row.error && <p className="error-text">{row.error}</p>}
                </li>
            ))}
        </ul>
    )
}
