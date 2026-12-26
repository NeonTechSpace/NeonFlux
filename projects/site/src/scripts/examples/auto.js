import { pickOne, restart, say, still, wait } from "./kit.js"

const messages = {
    scam: { text: "free nitro here: spam.example", rule: "links" },
    flood: { text: "@Mia @Ben @Lea @Sam @Rin @Jo look!!", rule: "mentions" },
    hello: { text: "Hi all, good to be here" },
}
const greetings = ["Hi all, good to be here", "Morning everyone", "Who won last night?"]

export default function start(root) {
    const gate = root.querySelector("[data-gate]"),
        log = root.querySelector("[data-log]"),
        verdict = root.querySelector("[data-verdict]")
    const mode = pickOne(root.querySelector(".words"), () => {})
    let caseNumber = 41,
        greeted = 0

    // The message flies from the button to the shield, and from there on to the channel when nothing stops it
    async function fly(from, text, stopped) {
        if (still()) return
        const shot = document.createElement("div")
        shot.className = "shot"
        shot.textContent = text
        root.append(shot)
        const home = shot.offsetParent.getBoundingClientRect(),
            start = from.getBoundingClientRect(),
            shield = gate.getBoundingClientRect(),
            end = log.getBoundingClientRect()
        const at = (x, y) => `translate(${x - home.left}px, ${y - home.top}px) translate(-50%, -50%)`
        const first = at(start.left + start.width / 2, start.top + start.height / 2),
            hit = at(shield.left + shield.width / 2, shield.top + shield.height * 0.46),
            last = at(end.left + Math.min(end.width / 2, 170), end.bottom - 30)
        await shot.animate(
            [
                { transform: `${first} scale(0.7)`, opacity: 0 },
                { opacity: 1, offset: 0.2 },
                { transform: `${hit} scale(${stopped ? 0.9 : 0.6})`, opacity: 1 },
            ],
            { duration: 520, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)", fill: "both" },
        ).finished
        if (stopped) {
            restart(gate, "struck")
            shot.classList.add("broken")
            await shot.animate(
                [
                    { transform: `${hit} scale(0.9)`, opacity: 1 },
                    { transform: `${hit} translate(-120px, 70px) rotate(-24deg) scale(0.5)`, opacity: 0 },
                ],
                { duration: 460, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)", fill: "both" },
            ).finished
        } else {
            await shot.animate(
                [
                    { transform: `${hit} scale(0.6)`, opacity: 0.2 },
                    { transform: `${last} scale(1)`, opacity: 1 },
                ],
                { duration: 420, easing: "cubic-bezier(0.1, 0.6, 0.3, 1)", fill: "both" },
            ).finished
        }
        shot.remove()
    }

    for (const button of root.querySelectorAll("[data-send]"))
        button.addEventListener("click", async () => {
            const { rule, text: fixed } = messages[button.dataset.send],
                text = rule ? fixed : greetings[greeted++ % greetings.length],
                who = rule ? "xX_deals" : "Riley",
                stopped = Boolean(rule) && mode() === "enforce"
            await fly(button, text, stopped)
            if (!stopped) say(log, who, text, "", 3)
            if (!rule) return
            await wait(80)
            verdict.textContent = stopped
                ? `Case #${caseNumber++}: Message deletion, Automod ${rule}`
                : `Case #${caseNumber++}: Log only, Automod ${rule} (watch only)`
            verdict.dataset.kind = stopped ? "stopped" : "dry"
            restart(verdict, "new")
        })
}
