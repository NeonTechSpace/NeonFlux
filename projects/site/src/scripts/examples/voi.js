import { still, wait } from "./kit.js"

export default function start(root) {
    // Each person keeps a place, including during the countdown and after the room closes
    for (const button of root.querySelectorAll(".people button")) {
        const room = root.querySelector(`[data-room="${button.value}"]`),
            lock = room.querySelector(".lock"),
            clock = room.querySelector(".clock")
        let turn = 0
        const setLock = (locked) => {
            lock.setAttribute("aria-pressed", String(locked))
            lock.firstElementChild.textContent = locked ? "Locked" : "Lock"
        }
        lock.addEventListener("click", () => setLock(lock.getAttribute("aria-pressed") !== "true"))
        button.addEventListener("click", async () => {
            const joins = button.getAttribute("aria-pressed") !== "true",
                mine = ++turn
            button.setAttribute("aria-pressed", String(joins))
            room.className = joins ? "new" : "empty"
            lock.hidden = !joins
            clock.hidden = joins
            if (joins) {
                room.hidden = false
                return
            }
            // Returning before the 45 seconds are up keeps the lock as it was
            for (let seconds = 45; seconds >= 0 && mine === turn; seconds -= 3) {
                clock.textContent = `0:${String(seconds).padStart(2, "0")}`
                if (still()) break
                await wait(90)
            }
            await wait(200)
            if (mine !== turn) return
            room.hidden = true
            setLock(false)
        })
    }
}
