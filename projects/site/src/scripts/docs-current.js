// The current in the docs: It comes in behind the bar and gathers in a pool under the page's object, in the color of the page's
// area, and it flows on into the footer. Between the two nothing is drawn, so reading costs nothing and nothing moves beside the text
import { startFlux } from "./flux/page.js"
import { isStill } from "./motion.js"

const VIOLET = [0.62, 0.46, 1]

export function startDocsCurrent() {
    const color = getComputedStyle(document.body)
        .getPropertyValue("--c-rgb")
        .split(" ")
        .map((part) => part / 255)
    let places = null,
        flux = null,
        asked = false
    const read = () => {
        // The start page shows one of three objects
        const picture = [...document.querySelectorAll(".prose-overview img, .way img")].find((img) => img.offsetWidth),
            art = picture?.getBoundingClientRect(),
            foot = document.querySelector(".foot").getBoundingClientRect()
        places = {
            art: art && {
                x: art.left + art.width / 2,
                top: art.top + scrollY,
                bottom: art.bottom + scrollY,
                wide: Math.max(art.width, art.height),
            },
            foot: foot.top + scrollY,
        }
    }
    const paint = ({ current, size, time, top, clip, pointer, ripple, unit }) => {
        const { art, foot } = places,
            { width, height } = size,
            slim = width < 700,
            body = Math.min(170, width * (slim ? 0.2 : 0.1)),
            x = art?.x ?? width * (slim ? 0.86 : 0.84),
            low = art ? art.bottom - art.wide * 0.12 : 300
        const seen = top < low + 420 || top + height > foot - 520
        const point = (y, at, wide, strong, [r, g, b] = color) => ({ y, x: at, wide: body * wide, strong, r, g, b })
        current.draw({
            time,
            top,
            clip,
            unit,
            pointer,
            ripple,
            points: [
                // It comes straight down on the object, clear of the list of parts beside it
                point(-120, x + body * 0.35, 0.7, 1, VIOLET),
                point(low * 0.45, x + body * 0.12, 0.8, 1.1),
                point(low, x, 0.8, art ? 0.9 : 0.5),
                point(low + (art ? 90 : 220), x - body * 0.1, 0.5, 0),
                point(foot - 480, width * 0.86, 0.5, 0),
                point(foot - 170, width * 0.72, 0.9, 0.9, VIOLET),
                point(foot + 60, width * 0.5, 1.9, 1),
            ],
            disc: art && {
                x: art.x,
                y: low - top,
                rx: Math.min(art.wide * 1.35, width - art.x + art.wide * 0.4),
                ry: art.wide * 0.42,
                strong: 1.05,
                grow: 1,
                a: color,
                b: VIOLET,
            },
        })
        return seen
    }
    const sync = async () => {
        if (isStill()) return flux?.pause(true)
        if (asked) return flux?.pause(false)
        asked = true
        read()
        new ResizeObserver(read).observe(document.body)
        document.querySelector(".who-am-i")?.addEventListener("change", read)
        flux = await startFlux(document.getElementById("flux"), { paint })
        if (isStill()) flux?.pause(true)
    }
    void sync()
    return sync
}
