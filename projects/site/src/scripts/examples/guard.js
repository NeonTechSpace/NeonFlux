import { pickOne, restart, wait } from "./kit.js"

export default function start(root) {
    const run = root.querySelector("[data-run]"),
        verdict = root.querySelector("[data-verdict]"),
        channels = [...root.querySelectorAll(".wall li")],
        modes = [...root.querySelectorAll(".words button")]
    const mode = pickOne(root.querySelector(".words"), () => {})
    const tell = (text, kind) => {
        verdict.textContent = text
        verdict.dataset.kind = kind
        restart(verdict, "new")
    }
    let used = false
    run.addEventListener("click", async () => {
        if (used) {
            for (const channel of channels) channel.className = ""
            used = false
            run.firstElementChild.textContent = "Hijack an account"
            return tell("", "")
        }
        run.disabled = true
        for (const button of modes) button.disabled = true
        const enforce = mode() === "enforce"
        tell("", "")
        // The limit starts at five deleted channels within 30 seconds
        for (const [index, channel] of channels.entries()) {
            await wait(280)
            if (enforce && index === 5) break
            channel.className = "gone"
        }
        if (enforce) {
            for (const channel of channels.slice(5)) channel.className = "safe"
            tell("Channels deleted at machine speed: Sam's dangerous roles are gone", "stopped")
        } else tell("Channels deleted at machine speed: Alert only", "dry")
        used = true
        run.firstElementChild.textContent = "Start over"
        run.disabled = false
        for (const button of modes) button.disabled = false
    })
}
