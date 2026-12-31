import { pickOne, restart, still } from "./kit.js"

export default function start(root) {
    const parts = [...root.querySelectorAll("[data-only]")],
        buoy = root.querySelector(".hook i")
    const look = (eyes) => {
        // The lifebuoy hangs where help is. It swings for whoever may see the ticket and is pulled up for everyone else
        if (eyes !== "others") restart(buoy, "swings")
        root.dataset.eyes = eyes
        for (const part of parts) part.hidden = !part.dataset.only.split(" ").includes(eyes)
    }
    pickOne(root.querySelector(".words"), look)
    look("riley")
    // Whoever follows the ticket here from its code sees where it goes on, once
    if (location.hash === "#sample" && !still()) root.querySelector(".seen").classList.add("lit")
}
