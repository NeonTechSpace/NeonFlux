// The evening goes on: People talk, someone new arrives, and NeonFlux does its work in between. It plays while it is on
// screen, waits while the visitor writes, and never starts over: Every round has another guest, another game and other words
import { areaLight } from "./home-current.js"
import { levelFor, line, still } from "./examples/kit.js"

const AREA = { welcome: [0.75, 0.58, 1], protect: [0.48, 0.65, 1], talk: [0.26, 0.86, 0.78], play: [0.96, 0.54, 0.84] }
const GUESTS = [
    { name: "Noor", hue: 24, pick: "#ffb37a", says: "Hello! Orange for me" },
    { name: "Theo", hue: 190, pick: "#7cc8ff", says: "Evening. Blue, always blue" },
    { name: "Juno", hue: 330, pick: "#ff9fd8", says: "Hi! Pink, obviously" },
    { name: "Kai", hue: 95, pick: "#b8e986", says: "Hey hey. Lime, please" },
    { name: "Riley", hue: 160, pick: "#7ee2a8", says: "Back again, still green" },
]
const NIGHTS = [
    { game: "Game night", when: "Saturday, 20:00", talk: ["Is the game on Saturday?", "Bringing dice"] },
    { game: "Movie night", when: "Friday, 21:00", talk: ["Movie on Friday?", "I'll bring popcorn"] },
    { game: "Karaoke", when: "Sunday, 19:00", talk: ["Who is singing on Sunday?", "Not me. Maybe me"] },
]
const CHATTER = [
    ["Mia", "Rain all day, perfect for staying in"],
    ["Lea", "New record is out, side B is the good one"],
    ["Mia", "Someone water the office plant"],
]
const XP_PER_MESSAGE = 15
const RISING = ["Ben", "Lea", "Mia"]
const HUES = { Mia: 280, Ben: 220, Lea: 300, Support: 265, You: 45 }

export function startEvening(section) {
    const log = section.querySelector("[data-log]"),
        crowd = section.querySelector("[data-people]"),
        channels = section.querySelector("[data-channels]"),
        modLog = section.querySelector("[data-log-channel]"),
        form = section.querySelector("[data-write]"),
        text = section.querySelector("[data-text]")
    const colors = { Riley: "#7ee2a8" },
        hues = { ...HUES, Riley: 160 }

    /* ---------- small pieces of the window ---------- */
    const slide = (element, from, to, duration = 380) => {
        if (!still()) element.animate([from, to], { duration, easing: "cubic-bezier(0.16, 1, 0.3, 1)" })
    }
    // Everything above moves up by exactly the height that came in, so the talk flows instead of jumping
    const push = (row) => {
        log.append(row)
        const high = row.offsetHeight + 14
        slide(log, { transform: `translateY(${high}px)` }, { transform: "none" })
        while (log.children.length > 14) log.firstElementChild.remove()
        return row
    }
    const say = (who, words, kind) => {
        const row = line(who, "", kind)
        if (who) {
            row.querySelector(".av").style.setProperty("--h", String(hues[who] ?? 240))
            row.dataset.who = who
            if (colors[who]) row.style.setProperty("--name", colors[who])
        }
        // An @name is bold, and everything else stays plain text whatever it holds
        row.querySelector("span").append(
            ...words.split(/(@\p{L}+)/u).map((part) => {
                if (!part.startsWith("@")) return part
                const name = document.createElement("strong")
                name.textContent = part
                return name
            }),
        )
        return push(row)
    }
    const person = (name) => crowd.querySelector(`[data-name="${name}"]`)
    const arrive = (name) => {
        if (person(name)) return
        const row = document.createElement("li"),
            face = document.createElement("i")
        row.dataset.name = name
        face.className = "av"
        face.style.setProperty("--h", String(hues[name] ?? 240))
        face.setAttribute("aria-hidden", "true")
        face.textContent = name[0]
        row.append(face, name)
        crowd.append(row)
        slide(row, { opacity: 0, transform: "translateX(18px)" }, { opacity: 1, transform: "none" })
        // The list never grows past the window: Whoever came first says good night
        const guests = [...crowd.children].filter(
            (item) => !(item.dataset.name in HUES) && item.dataset.name !== "NeonFlux",
        )
        if (guests.length > 3) leave(guests[0])
    }
    const leave = (row, by = "18px") => {
        if (still()) return row.remove()
        const gone = row.animate([{ opacity: 1 }, { opacity: 0, transform: `translateX(${by})` }], {
            duration: 420,
            easing: "ease-in",
            fill: "forwards",
        })
        gone.finished.then(
            () => row.remove(),
            () => {},
        )
    }
    const paintName = (name, color) => {
        colors[name] = color
        for (const row of [person(name), ...log.querySelectorAll(`[data-who="${name}"]`)])
            row?.style.setProperty("--name", color)
        person(name)?.classList.add("lit")
        setTimeout(() => person(name)?.classList.remove("lit"), 1600)
    }
    // Gone before anyone reads it: The line breaks up into light and the talk closes over it
    const vanish = async (row) => {
        const high = row.offsetHeight + 14
        if (!still())
            await row
                .animate(
                    [
                        { opacity: 1, filter: "blur(0px)", transform: "none" },
                        { opacity: 0, filter: "blur(9px)", transform: "translateX(26px) scale(1.02)" },
                    ],
                    { duration: 420, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)" },
                )
                .finished.catch(() => {})
        row.remove()
        slide(log, { transform: `translateY(${-high}px)` }, { transform: "none" })
        modLog.classList.add("new")
        setTimeout(() => modLog.classList.remove("new"), 9000)
    }
    const typing = (() => {
        const row = document.createElement("p")
        row.className = "typing"
        row.setAttribute("aria-hidden", "true")
        form.before(row)
        return (who) => (row.textContent = who ? `${who} is typing` : "")
    })()

    /* ---------- the ticket only two people see ---------- */
    let ticket = 12
    const openTicket = (guest) => {
        const row = document.createElement("li")
        row.className = "secret"
        row.append(`ticket-${ticket++}`)
        for (const name of [guest, "Support"]) {
            const face = document.createElement("i")
            face.className = "av"
            face.style.setProperty("--h", String(hues[name]))
            face.textContent = name[0]
            row.append(face)
        }
        channels.append(row)
        slide(row, { opacity: 0, transform: "translateX(-18px)" }, { opacity: 1, transform: "none" })
        for (const name of [guest, "Support"]) person(name)?.classList.add("lit")
        return () => {
            for (const name of [guest, "Support"]) person(name)?.classList.remove("lit")
            leave(row, "-18px")
        }
    }

    /* ---------- the event whose last seats go ---------- */
    const postEvent = ({ game, when }) => {
        const row = line("NeonFlux", "", "card"),
            body = row.querySelector("p"),
            title = document.createElement("strong"),
            seats = document.createElement("span"),
            state = document.createElement("em")
        title.textContent = game
        seats.className = "seats"
        for (let i = 0; i < 12; i++) seats.append(document.createElement("i"))
        body.lastElementChild.append(title, ` ${when}`)
        body.append(seats, state)
        push(row)
        return (taken) => {
            ;[...seats.children].forEach((seat, i) => seat.classList.toggle("on", i < taken))
            state.textContent = taken >= 12 ? "✅ 12 of 12, the next one waits" : `✅ ${taken} of 12`
        }
    }

    /* ---------- time that stops while nobody looks and while the visitor writes ---------- */
    let near = false,
        quietUntil = 0
    const runs = () => near && !document.hidden && !still() && performance.now() > quietUntil
    const pause = (ms) =>
        new Promise((next) => {
            let left = ms
            const tick = setInterval(() => {
                if (!runs()) return
                left -= 100
                if (left > 0) return
                clearInterval(tick)
                next()
            }, 100)
        })
    const speak = async (who, words) => {
        typing(who)
        await pause(700 + words.length * 26)
        typing("")
        say(who, words)
    }
    new IntersectionObserver(
        ([entry]) => {
            near = entry.isIntersecting
            if (!near) areaLight(null)
        },
        { rootMargin: "-22% 0px" },
    ).observe(section)

    /* ---------- one round of the evening ---------- */
    async function round(n) {
        const guest = GUESTS[n % GUESTS.length],
            night = NIGHTS[n % NIGHTS.length],
            rising = RISING[n % RISING.length]
        hues[guest.name] = guest.hue
        await pause(1500)
        await speak(...CHATTER[n % CHATTER.length])
        await pause(1700)

        areaLight(AREA.welcome)
        arrive(guest.name)
        say("", `${guest.name} joined`, "sys")
        await pause(900)
        say("NeonFlux", `Welcome @${guest.name} to Moonlight Café. Pick a color and pull up a chair`)
        await pause(1500)
        await speak(guest.name, guest.says)
        await pause(500)
        paintName(guest.name, guest.pick)
        await pause(2600)

        await speak("Ben", night.talk[0])
        await pause(900)
        areaLight(AREA.protect)
        hues.freebies = 0
        const scam = say("freebies", "FREE NITRO for everyone, first 100 only: spam.example/gift")
        await pause(520)
        await vanish(scam)
        await pause(1500)
        await speak("Lea", n % 2 ? "Did something just flash by?" : "Was there a message just now?")
        await pause(700)
        await speak("Mia", n % 2 ? "Not anymore" : "Already gone")
        await pause(2400)

        areaLight(AREA.play)
        await speak(rising, night.talk[1])
        await pause(700)
        say("NeonFlux", `@${rising} reached level ${5 + n}`)
        paintName(rising, "#ffd27a")
        await pause(3000)

        areaLight(AREA.talk)
        const close = openTicket(guest.name)
        await pause(4200)

        areaLight(AREA.play)
        const fill = postEvent(night)
        fill(8)
        for (const taken of [9, 10, 11, 12]) {
            await pause(taken === 9 ? 1500 : 620)
            fill(taken)
        }
        await pause(1900)
        close()
        await speak("Support", "Sorted. Kettle still warm?")
        await pause(2600)
        areaLight(null)
        await pause(1400)
        void round(n + 1)
    }

    /* ---------- the visitor sits down too ---------- */
    let said = 0
    const answers = [
        "Good to have you here",
        "Ha, same",
        "Pull up a chair",
        "That's the spirit",
        "Now I want tea as well",
    ]
    const answer = async (words) => {
        const wait = (ms) => new Promise((next) => setTimeout(next, still() ? 0 : ms))
        const lower = words.toLowerCase()
        const mine = say("You", words)
        if (/(free|nitro|gift|spam\.example)/.test(lower) && /(\.\w{2,}|https?:)/.test(lower)) {
            areaLight(AREA.protect)
            await wait(420)
            return vanish(mine)
        }
        if (lower.startsWith("!")) {
            await wait(380)
            if (lower === "!ping") return say("NeonFlux", "Pong!")
            if (/^!(rank|level)\b/.test(lower)) {
                areaLight(AREA.play)
                const xp = said * XP_PER_MESSAGE
                return say("NeonFlux", `@You are at level ${levelFor(xp)} with ${xp} XP`)
            }
            if (/^!help\b/.test(lower)) return say("NeonFlux", "!rank, !ticket open, !event list, !profile, !mydata")
            if (/^!ticket\b/.test(lower)) {
                areaLight(AREA.talk)
                hues.You ??= 45
                return void setTimeout(openTicket("You"), 9000)
            }
            return
        }
        await wait(900)
        const who = ["Mia", "Lea", "Ben"][said % 3]
        typing(who)
        await wait(1100)
        typing("")
        say(
            who,
            /\b(hi|hey|hello|hallo|moin|evening)\b/.test(lower)
                ? "Hey! There is a free chair next to the heater"
                : answers[said % answers.length],
        )
    }
    text.addEventListener("input", () => (quietUntil = performance.now() + 9000))
    text.addEventListener("focus", () => (quietUntil = performance.now() + 9000))
    text.addEventListener("blur", () => (quietUntil = Math.min(quietUntil, performance.now() + 2500)))
    form.addEventListener("submit", (event) => {
        event.preventDefault()
        const words = text.value.trim()
        if (!words) return
        text.value = ""
        quietUntil = performance.now() + 6500
        arrive("You")
        said++
        void answer(words)
    })
    void round(0)
}
