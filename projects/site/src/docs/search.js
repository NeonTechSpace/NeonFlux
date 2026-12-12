// Match the current version's own navigation before full-text mentions
const aliases = {
    "first-steps": ["setup", "health", "permissions", "help", "prefix", "recovery"],
    overview: ["install", "installation", "self hosting", "self host", "bot only", "hosting", "host"],
    "docker-compose": ["docker", "compose"],
    "keeping-it-running": ["update", "upgrade", "restore drill"],
    dashboard: ["web dashboard", "login", "sign in", "oauth", "oauth callback"],
    backend: ["convex", "bot api secret", "neonflux bot api secret"],
    bot: ["bot token", "fluxer bot token"],
    mcp: ["token", "mcp token", "tokens"],
    leveling: ["xp", "rank", "levels"],
    analytics: ["stats"],
    messages: ["publish", "publishing", "schedule", "scheduled posts"],
    birthdays: ["birthday", "milestone", "anniversary"],
    "your-data": ["mydata", "delete my data"],
    backup: ["export", "restore", "backups"],
    tickets: ["ticket"],
    "looking-for-group": ["lfg"],
    verification: ["verify"],
    moderation: ["mod", "appeal", "defcon"],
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
