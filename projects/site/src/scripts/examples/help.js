import { say, wait } from "./kit.js"

const steps = [
    {
        command: "!answer link-account",
        who: "Mod",
        title: "Linking an account",
        reply: "Open Settings, then Accounts, then press Link",
    },
    {
        command: "!solved",
        who: "Lea",
        reply: "Marked as solved and closed. Send a message here to reopen it",
    },
]

export default function start(root) {
    const $ = (name) => root.querySelector(`[data-${name}]`)
    const go = $("go"),
        log = $("log"),
        first = log.innerHTML
    let at = 0
    go.addEventListener("click", async () => {
        if (at === steps.length) {
            at = 0
            log.innerHTML = first
            log.scrollTop = 0
            $("tag").hidden = true
            go.querySelector("span").textContent = steps[0].command
            return
        }
        const step = steps[at++]
        go.disabled = true
        say(log, step.who, step.command, "typed", 5)
        log.scrollTop = log.scrollHeight
        await wait(420)
        const answer = say(log, "NeonFlux", step.reply, "", 5)
        if (step.title) {
            const title = document.createElement("strong")
            title.textContent = step.title
            answer.querySelector("span").prepend(title, document.createElement("br"))
        }
        log.scrollTop = log.scrollHeight
        $("tag").hidden = at < steps.length
        go.querySelector("span").textContent = steps[at]?.command ?? "Start over"
        go.disabled = false
    })
}
