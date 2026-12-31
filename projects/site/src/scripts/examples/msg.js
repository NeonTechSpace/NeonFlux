import { line, pickOne, say } from "./kit.js"

const plans = {
    now: { go: "Post it" },
    once: { go: "Schedule it", jump: "Jump to Saturday", days: ["Saturday, 09:00"] },
    weekly: { go: "Schedule it", jump: "Jump two weeks", days: ["Monday, 09:00", "Monday after, 09:00"] },
}

export default function start(root) {
    const $ = (name) => root.querySelector(`[data-${name}]`)
    const go = $("go"),
        log = $("log"),
        text = $("text")
    // A planned post already hangs in the channel, pale until its time comes
    let planned = []
    const drop = () => {
        for (const row of planned) row.remove()
        planned = []
        text.disabled = false
    }
    const mode = pickOne(root.querySelector(".words"), (value) => {
        drop()
        go.firstElementChild.textContent = plans[value].go
    })
    go.addEventListener("click", () => {
        const plan = plans[mode()],
            words = text.value.trim() || "Season 3 starts Saturday"
        if (!plan.days) {
            say(log, "NeonFlux", words, "", 5)
            log.scrollTop = log.scrollHeight
            return
        }
        if (planned.length === 0) {
            planned = plan.days.flatMap((day) => [line("", day, "sys pale"), line("NeonFlux", words, "pale")])
            log.append(...planned)
            log.scrollTop = log.scrollHeight
            text.disabled = true
            go.firstElementChild.textContent = plan.jump
            return
        }
        for (const row of planned) row.classList.remove("pale")
        planned = []
        text.disabled = false
        go.firstElementChild.textContent = plan.go
        while (log.children.length > 5) log.firstElementChild.remove()
        log.scrollTop = log.scrollHeight
    })
}
