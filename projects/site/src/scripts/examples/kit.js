// What the working examples share: Chat lines, waiting that calm mode skips, and pick-one button groups
export const still = () => document.documentElement.hasAttribute("data-still")
export const wait = (ms) => (still() ? Promise.resolve() : new Promise((done) => setTimeout(done, ms)))

/** The same sums the bot uses: Level N starts at 100 * N² XP */
export const levelFor = (xp) => Math.floor(Math.sqrt(xp / 100))

const HUES = { Riley: 200, Mia: 280, Ben: 220, Lea: 300, Sam: 230, Alex: 190, Support: 265, Mod: 265, xX_deals: 340 }

/** Builds a chat line. Text is always set as text, so whatever a visitor types stays text */
export function line(who, text, kind = "") {
    const row = document.createElement("div"),
        body = document.createElement("p"),
        words = document.createElement("span")
    row.className = `say ${kind} new`
    words.textContent = text
    if (who) {
        const face = document.createElement("i"),
            name = document.createElement("b")
        face.className = who === "NeonFlux" ? "av bot" : "av"
        face.style.setProperty("--h", String(HUES[who] ?? 240))
        face.setAttribute("aria-hidden", "true")
        if (who === "NeonFlux") {
            const picture = new Image(160, 176)
            picture.src = "/art/neonflux-bot.webp"
            picture.alt = ""
            face.append(picture)
        } else face.textContent = who[0]
        name.textContent = who
        row.append(face)
        body.append(name)
    }
    body.append(words)
    row.append(body)
    return row
}

/** Adds a line and lets the oldest ones go, so a room keeps its height */
export function say(room, who, text, kind, keep = 4) {
    const row = line(who, text, kind)
    room.append(row)
    while (room.children.length > keep) room.firstElementChild.remove()
    return row
}

/** Runs a pick-one group of buttons and reports the chosen value */
export function pickOne(group, onPick) {
    const buttons = [...group.querySelectorAll("button")]
    for (const button of buttons)
        button.addEventListener("click", () => {
            if (button.getAttribute("aria-pressed") === "true") return
            for (const other of buttons) other.setAttribute("aria-pressed", String(other === button))
            onPick(button.value, button)
        })
    return () => buttons.find((button) => button.getAttribute("aria-pressed") === "true")?.value
}

export const restart = (element, name) => {
    element.classList.remove(name)
    // Reading the layout makes the browser notice the class was gone
    element.getBoundingClientRect()
    element.classList.add(name)
}
