import { pickOne, restart, say, still, wait } from "./kit.js"

const messages = {
    scam: { text: "free nitro here: spam.example", rule: "links" },
    flood: { text: "@Mia @Ben @Lea @Sam @Rin @Jo look!!", rule: "mentions" },
    hello: { text: "Hi all, good to be here" },
}
const greetings = ["Hi all, good to be here", "Morning everyone", "Who won last night?"]

// On a hinge nothing crosses it: The button and the channel each answer on their own half
const folded = matchMedia("(horizontal-viewport-segments: 2)")
const inView = (element) => {
    const { width, top, bottom } = element.getBoundingClientRect()
    return width > 0 && bottom > 0 && top < innerHeight
}

export default function start(root) {
    const gate = root.querySelector("[data-gate]"),
        room = root.querySelector(".room"),
        log = root.querySelector("[data-log]"),
        verdict = root.querySelector("[data-verdict]"),
        // The shield beside the title. It keeps quiet while the large one is at work
        title = document.querySelector(".f-art"),
        shields = [gate, title].filter(Boolean)
    const mode = pickOne(root.querySelector(".words"), () => {})
    let caseNumber = 41,
        greeted = 0,
        attempt = 0

    if (title)
        new IntersectionObserver(([entry]) => title.toggleAttribute("data-quiet", entry.isIntersecting), {
            threshold: 0.6,
        }).observe(gate)

    // A message reaches the shield, or the edge of the channel where no shield is on the screen. A blocked one dents the light at the
    // rim and falls away, any other goes on into the channel
    async function fly(from, text, stopped) {
        const shield = folded.matches ? null : shields.find(inView),
            meets = shield ?? room
        if (still()) return
        if (folded.matches || !inView(meets)) {
            await wait(180)
            if (stopped) restart(room, "struck")
            return
        }
        const shot = document.createElement("div")
        shot.className = "shot"
        shot.textContent = text
        root.append(shot)
        const home = shot.offsetParent.getBoundingClientRect(),
            start = from.getBoundingClientRect(),
            goal = meets.getBoundingClientRect(),
            half = shot.offsetWidth / 2 + 8
        // Whole on the screen, however narrow that is
        const keep = (x) => Math.max(half, Math.min(document.documentElement.clientWidth - half, x)),
            at = (x, y) => `translate(${keep(x) - home.left}px, ${y - home.top}px) translate(-50%, -50%)`
        const first = at(start.left + start.width / 2, start.top + start.height / 2),
            x = goal.left + goal.width / 2,
            y = shield ? goal.top + goal.height * 0.46 : goal.top + 10,
            hit = at(x, y)
        await shot.animate(
            [
                { transform: `${first} scale(0.7)`, opacity: 0 },
                { opacity: 1, offset: 0.25 },
                { transform: `${hit} scale(${stopped ? 0.9 : 0.7})`, opacity: 1 },
            ],
            { duration: 340, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)", fill: "both" },
        ).finished
        const away = stopped
            ? [
                  { transform: `${hit} scale(0.9)`, opacity: 1 },
                  { transform: `${at(x - 90, y + 76)} rotate(-16deg) scale(0.55)`, opacity: 0 },
              ]
            : [
                  { transform: `${hit} scale(0.7)`, opacity: 1 },
                  { transform: `${at(goal.left + goal.width / 2, y + 40)} scale(0.9)`, opacity: 0 },
              ]
        if (stopped) {
            restart(meets, "struck")
            shot.classList.add("broken")
        }
        // The outcome does not wait for the last bit of the fall
        void shot
            .animate(away, { duration: stopped ? 420 : 200, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)", fill: "both" })
            .finished.then(() => shot.remove())
        await wait(150)
    }

    for (const button of root.querySelectorAll("[data-send]"))
        button.addEventListener("click", async () => {
            const { rule, text: fixed } = messages[button.dataset.send],
                text = rule ? fixed : greetings[greeted++ % greetings.length],
                who = rule ? "xX_deals" : "Riley",
                stopped = Boolean(rule) && mode() === "enforce",
                mine = ++attempt
            // What the last message led to goes at once, so it never stands beside this one
            verdict.textContent = ""
            verdict.dataset.kind = ""
            await fly(button, text, stopped)
            if (!stopped) say(log, who, text, "", 3)
            if (!rule || mine !== attempt) return
            verdict.textContent = stopped
                ? `Case #${caseNumber++}: Message deletion, Automod ${rule}`
                : `Case #${caseNumber++}: Log only, Automod ${rule} (watch only)`
            verdict.dataset.kind = stopped ? "stopped" : "dry"
            restart(verdict, "new")
        })
}
