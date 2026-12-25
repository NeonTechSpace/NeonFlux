import { restart, still, wait } from "./kit.js"

// The same sums the bot uses: Level N starts at 100 * N² XP
const levelFor = (xp) => Math.floor(Math.sqrt(xp / 100))
const startOf = (level) => 100 * level * level
const openers = ["Same time this week?", "Bringing the snacks", "Who is hosting?", "Count me in"]

export default function start(root) {
    const $ = (name) => root.querySelector(`[data-${name}]`)
    const input = $("text"),
        clock = $("clock"),
        said = new Set()
    let xp = 1570,
        turn = 0,
        waiting = false
    // A member earns once a minute, which passes faster here
    async function pause() {
        waiting = true
        for (let seconds = 60; seconds > 0 && !still(); seconds -= 2) {
            clock.textContent = `Earns again in 0:${String(Math.min(59, seconds)).padStart(2, "0")}`
            await wait(110)
        }
        clock.textContent = "Earns once a minute"
        waiting = false
    }
    $("form").addEventListener("submit", (event) => {
        event.preventDefault()
        const text = input.value.trim()
        if (!text) return
        const key = text.toLowerCase().replace(/\s+/g, " "),
            before = levelFor(xp)
        // Commands, the same text again and a second message within the minute are worth nothing
        const earned = text.startsWith("!") || said.has(key) || waiting ? 0 : 15
        said.add(key)
        xp += earned
        const level = levelFor(xp),
            next = startOf(level + 1)
        $("level").textContent = level
        $("bar").style.setProperty("--v", String(Math.max(0.02, (xp - startOf(level)) / (next - startOf(level)))))
        $("plus").textContent = `+${earned} XP`
        restart($("plus"), "new")
        $("state").textContent =
            level > before && level === 4
                ? "Level 4, Regular role"
                : `${xp.toLocaleString("en")} of ${next.toLocaleString("en")} XP`
        if (level > before) restart($("podium"), "up")
        else if (earned) restart($("podium"), "bump")
        if (earned) void pause()
        input.value = openers[turn++ % openers.length]
        input.select()
    })
}
