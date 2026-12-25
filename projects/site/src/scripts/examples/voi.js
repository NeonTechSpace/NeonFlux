import { still, wait } from "./kit.js"

export default function start(root) {
    const rooms = root.querySelector("[data-rooms]")
    const roomOf = (name) => rooms.querySelector(`[data-room="${name}"]`)
    const makeRoom = (name, color) => {
        const room = document.createElement("li"),
            face = document.createElement("i"),
            label = document.createElement("b"),
            lock = document.createElement("button")
        room.dataset.room = name
        room.className = "new"
        face.className = "av"
        face.style.cssText = color
        face.setAttribute("aria-hidden", "true")
        face.textContent = name[0]
        label.textContent = `${name}'s room`
        lock.type = "button"
        lock.className = "lock"
        lock.setAttribute("aria-pressed", "false")
        lock.textContent = "Lock"
        room.append(face, label, lock)
        return room
    }
    /** The rooms that count down, each with what it gets back when its owner returns */
    const empty = new Map()
    rooms.addEventListener("click", (event) => {
        const lock = event.target.closest(".lock")
        if (!lock) return
        const locked = lock.getAttribute("aria-pressed") !== "true"
        lock.setAttribute("aria-pressed", String(locked))
        lock.textContent = locked ? "Locked" : "Lock"
    })
    for (const button of root.querySelectorAll(".people button"))
        button.addEventListener("click", async () => {
            const name = button.value,
                joins = button.getAttribute("aria-pressed") !== "true",
                room = roomOf(name)
            button.setAttribute("aria-pressed", String(joins))
            if (joins && room) {
                // Joining again leads back to the room that still waits, with its lock as it was
                const { face, lock, clock } = empty.get(room)
                empty.delete(room)
                room.className = "new"
                room.prepend(face)
                clock.replaceWith(lock)
                return
            }
            if (joins) {
                rooms.append(makeRoom(name, button.style.cssText))
                return
            }
            // An empty room lives for 45 seconds, which pass faster here
            const clock = document.createElement("span"),
                face = room.querySelector(".av"),
                lock = room.querySelector(".lock"),
                waits = () => empty.get(room)?.clock === clock
            clock.className = "clock"
            empty.set(room, { face, lock, clock })
            room.className = "empty"
            face.remove()
            lock.replaceWith(clock)
            for (let seconds = 45; seconds >= 0 && waits(); seconds -= 3) {
                clock.textContent = `0:${String(seconds).padStart(2, "0")}`
                if (still()) break
                await wait(90)
            }
            await wait(200)
            if (!waits()) return
            empty.delete(room)
            room.remove()
        })
}
