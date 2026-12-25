// A feature page: The shared bar, its one working example, copy buttons on the commands, and the current in the color of
// the page's area, which runs past the object and on to the example
import { pauseUnderMenu, startFlux } from "./flux/page.js"
import { keepPlace } from "./place.js"
import { startExamples } from "./scenes.js"
import { isStill, startSite } from "./site.js"

const page = document.querySelector(".f-page")
const color = page.dataset.rgb.split(" ").map((part) => part / 255),
    deep = [0.45, 0.42, 1]
let places = null
const read = () => {
    const at = (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect()
        return { top: box.top + scrollY, bottom: box.bottom + scrollY, middle: box.left + box.width / 2 }
    }
    places = {
        art: at(".f-art"),
        example: at(".f-try .ex"),
        type: at(".f-type"),
        know: at(".f-know"),
        foot: at(".foot"),
    }
}
new ResizeObserver(read).observe(page)

function paint({ current, size, time, pointer, ripple, unit }) {
    const { art, example, type, know, foot } = places,
        { width } = size,
        slim = width < 700,
        body = Math.min(180, width * (slim ? 0.19 : 0.1))
    const point = (y, x, wide, strong, [r, g, b] = color) => ({ y, x, wide: body * wide, strong, r, g, b })
    current.draw({
        time,
        top: scrollY,
        unit,
        pointer,
        ripple,
        points: [
            point(-140, width * (slim ? 0.72 : 0.5), 0.9, 1),
            point((art.top + art.bottom) / 2, art.middle + body * 0.3, 1.1, 1.1),
            point(example.top + 40, width * (slim ? 0.3 : 0.34), 1, 0.9, deep),
            point((example.top + example.bottom) / 2 + 60, width * (slim ? 0.8 : 0.7), 1.3, 1),
            point(type.top + 60, width * (slim ? 0.94 : 0.95), 0.7, 0.75),
            point((know.top + know.bottom) / 2, width * (slim ? 0.98 : 0.95), 0.34, 0.6, deep),
            point(foot.top - 260, width * 0.72, 0.8, 0.9),
            point(foot.top + 40, width * 0.5, 1.9, 1),
        ],
    })
}

let flux = null
const start = async () => {
    read()
    flux = await startFlux(document.getElementById("flux"), { paint })
    if (flux) pauseUnderMenu(flux)
    else document.documentElement.setAttribute("data-still", "")
}
startSite({
    onMotion: () => {
        if (flux) flux.pause(isStill())
        else if (!isStill()) void start()
    },
})
startExamples()
keepPlace()
if (!isStill()) void start()

for (const button of document.querySelectorAll("[data-copy]"))
    button.addEventListener("click", () => {
        void navigator.clipboard.writeText(button.dataset.copy).then(
            () => {
                button.textContent = "Copied"
                setTimeout(() => (button.textContent = "Copy"), 1400)
            },
            () => {},
        )
    })
