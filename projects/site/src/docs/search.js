// Match the current version's own navigation before full-text mentions
const aliases = {
    "first-steps": ["setup", "health", "permissions", "help", "prefix", "recovery"],
    overview: ["install", "installation", "self hosting", "self host", "bot only", "hosting", "host"],
    "docker-compose": ["docker", "compose"],
    "keeping-it-running": ["update", "upgrade", "restore drill"],
    dashboard: ["web dashboard", "login", "sign in", "oauth", "oauth callback"],
    backend: ["convex", "bot api secret", "neonflux bot api secret"],
    bot: ["bot token", "fluxer bot token"],
    mcp: ["token", "mcp token", "tokens", "mcp access", "api key", "ai assistant"],
    leveling: ["xp", "rank", "levels"],
    analytics: ["stats", "server analytics"],
    messages: ["publish", "publishing", "schedule", "scheduled posts"],
    birthdays: ["birthday", "milestone", "anniversary"],
    "your-data": ["mydata", "delete my data"],
    "custom-responses": ["custom", "auto", "autoresponder", "autoresponders", "automatic replies"],
    counters: ["counter", "counter channels", "member count"],
    reminders: ["remind", "personal reminders"],
    "structure-editor": ["server structure", "channels"],
    voice: ["temporary voice", "join to create"],
    "help-desk": ["forum help desk", "helpdesk"],
    logs: ["audit log", "channel logs", "history"],
    backup: ["export", "restore", "server export", "settings templates"],
    tickets: ["ticket"],
    "looking-for-group": ["lfg"],
    verification: ["verify"],
    moderation: ["mod", "appeal", "defcon", "warn", "ban", "mute", "kick"],
    automod: ["spam", "scam", "scams", "bad words", "banned words", "word filter", "blocked words"],
    lockdown: ["raid", "lock server", "server wide lockdown"],
    reports: ["report"],
    "link-previews": ["embeds", "previews", "preview"],
    welcome: ["greeting", "greetings", "goodbye"],
}
const normalize = (text) =>
    (text ?? "")
        .toLowerCase()
        .trim()
        .replace(/^!/, "")
        .replace(/[-_ ]+/g, " ")

export function directGuide(query, pages) {
    const term = normalize(query)
    if (!term) return
    const exact = pages.find(({ title, slug }) => normalize(title) === term || normalize(slug) === term)
    if (exact) return exact
    const [verb, feature] = term.split(" ")
    const command = verb === "setup" && feature ? feature : query.trim().startsWith("!") ? verb : term
    return pages.find(({ slug }) => aliases[slug]?.includes(command) || normalize(slug) === command)
}

/** Commands that fit a query, closest first. Rows are [command, does, who, href, guide, area] as commands.json holds them */
export function matchCommands(query, rows, most = 6) {
    const typed = query.trim().toLowerCase()
    const asCommand = typed.startsWith("!"),
        words = typed.replace(/^!/, "").split(/\s+/).filter(Boolean)
    if (words.length === 0) return []
    return rows
        .flatMap((row, at) => {
            const command = row[0].toLowerCase().replaceAll("!", ""),
                all = `${command} ${row[1].toLowerCase()}`
            if (command.startsWith(words.join(" "))) return [{ row, at, rank: 0 }]
            if (words.every((word) => command.includes(word))) return [{ row, at, rank: 1 }]
            if (!asCommand && words.every((word) => word.length > 2 && all.includes(word)))
                return [{ row, at, rank: 2 }]
            return []
        })
        .toSorted((a, b) => a.rank - b.rank || a.at - b.at)
        .slice(0, most)
        .map(({ row }) => row)
}
