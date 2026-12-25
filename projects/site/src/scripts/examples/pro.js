import { pickOne } from "./kit.js"

export default function start(root) {
    const $ = (name) => root.querySelector(`[data-${name}]`)
    for (const part of ["bio", "link"]) {
        const input = $(`${part}-in`)
        const show = () => ($(part).textContent = input.value)
        input.addEventListener("input", show)
        show()
    }
    const card = $("card"),
        dots = root.querySelector(".dots")
    for (const dot of dots.children) dot.style.setProperty("--dot", dot.value)
    pickOne(dots, (color) => card.style.setProperty("--accent", color))
}
