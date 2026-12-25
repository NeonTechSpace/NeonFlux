import { restart } from "./kit.js"

/** The next Saturday at 20:00 in Berlin, as the moment it really is */
export function nextGameNight(now = new Date()) {
    const day = new Date(now)
    day.setUTCDate(day.getUTCDate() + ((6 - day.getUTCDay() + 7) % 7 || 7))
    // Berlin is one or two hours ahead of UTC, so one of these two reads 20:00 there
    for (const hour of [18, 19]) {
        day.setUTCHours(hour, 0, 0, 0)
        const there = new Intl.DateTimeFormat("en-GB", {
            timeZone: "Europe/Berlin",
            hour: "2-digit",
            hourCycle: "h23",
        }).format(day)
        if (there === "20") return day
    }
    return day
}

export default function start(root) {
    const seats = root.querySelector("[data-seats]"),
        verdict = root.querySelector("[data-verdict]"),
        buttons = [...root.querySelectorAll(".answers button")]
    root.querySelector("[data-when]").textContent = new Intl.DateTimeFormat("en", {
        weekday: "long",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZoneName: "short",
    }).format(nextGameNight())
    for (let i = 0; i < 20; i++) seats.append(document.createElement("i"))
    let answer = ""
    const paint = () => {
        const taken = 19 + (answer === "going" ? 1 : 0)
        ;[...seats.children].forEach((seat, i) => {
            seat.className = i < 19 ? "on" : i < taken ? "on mine" : ""
        })
        verdict.textContent = `${taken} of 20 seats`
    }
    for (const button of buttons)
        button.addEventListener("click", () => {
            answer = answer === button.value ? "" : button.value
            for (const other of buttons) other.setAttribute("aria-pressed", String(other.value === answer))
            paint()
            restart(verdict, "new")
        })
    paint()
}
