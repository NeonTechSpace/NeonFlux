import { pickOne, still } from "./kit.js"

export default function start(root) {
    const parts = [...root.querySelectorAll("[data-only]")]
    const look = (eyes) => {
        root.dataset.eyes = eyes
        for (const part of parts) part.hidden = !part.dataset.only.split(" ").includes(eyes)
    }
    pickOne(root.querySelector(".words"), look)
    look("riley")
    // Whoever follows the ticket here from its code sees where it goes on, once
    if (location.hash === "#sample" && !still()) root.querySelector(".seen").classList.add("lit")
}
