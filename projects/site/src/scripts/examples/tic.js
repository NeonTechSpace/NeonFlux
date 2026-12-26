import { pickOne } from "./kit.js"

export default function start(root) {
    const parts = [...root.querySelectorAll("[data-only]")]
    const look = (eyes) => {
        root.dataset.eyes = eyes
        for (const part of parts) part.hidden = !part.dataset.only.split(" ").includes(eyes)
    }
    pickOne(root.querySelector(".words"), look)
    look("riley")
}
