// A hand on the closed box: It follows whoever drags it, with a little weight, and springs back into its place when it is let go.
// Everything is measured in the units of the box, whose sides are two of them long

/** How far a press has to travel sideways before it is a grip and no tap, in pixels */
const SLACK = 8
/** The highest it can be lifted, and how far it gives way downwards on its light */
const LIFT = 0.62,
    PRESS = 0.05

export function createGrip(button, { scale, room, free }) {
    const at = [0, 0],
        speed = [0, 0]
    let from = null,
        to = [0, 0],
        held = false,
        dragged = false
    const letGo = () => {
        from = null
        held = false
        to = [0, 0]
        button.removeAttribute("data-held")
    }
    button.addEventListener("pointerdown", (event) => {
        dragged = false
        if (event.button || !free()) return
        from = { id: event.pointerId, x: event.clientX, y: event.clientY, at: [...at] }
    })
    button.addEventListener("pointermove", (event) => {
        if (!from || event.pointerId !== from.id) return
        const x = event.clientX - from.x,
            y = event.clientY - from.y
        if (!held) {
            // A finger that moves up or down scrolls the page
            if (Math.abs(x) < SLACK || Math.abs(x) < Math.abs(y)) return
            held = dragged = true
            button.setPointerCapture(event.pointerId)
            button.setAttribute("data-held", "")
        }
        const side = Math.max(0.12, room())
        // Towards the end of the room it gets harder, so there is no wall to feel
        to = [
            side * Math.tanh((from.at[0] + x / scale()) / side),
            Math.max(-PRESS, LIFT * Math.tanh((from.at[1] - y / scale()) / LIFT)),
        ]
    })
    for (const end of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(end, letGo)
    return {
        /** Whether the press that just ended was a grip, which is asked once by the click it leads to */
        wasGrip: () => dragged && !(dragged = false),
        /** Moves it on by some seconds. A held box is with the hand within a tenth of a second, a free one is home in about half of one */
        step(dt) {
            const pace = held ? 26 : 12.5,
                loss = held ? 1 : 0.62,
                parts = Math.max(1, Math.ceil(dt * 120)),
                part = dt / parts
            for (let i = 0; i < parts; i++)
                for (const k of [0, 1]) {
                    speed[k] += ((to[k] - at[k]) * pace ** 2 - 2 * loss * pace * speed[k]) * part
                    at[k] += speed[k] * part
                }
            // It lands on its light and does not sink into it
            if (!held && at[1] < 0) {
                at[1] = 0
                speed[1] = Math.abs(speed[1]) * 0.24
            }
            return { x: at[0], y: at[1], turn: speed[0] * 0.022, dip: speed[1] * 0.012 }
        },
    }
}
