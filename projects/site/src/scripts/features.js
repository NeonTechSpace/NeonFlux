// The page with every feature: The shared bar and a field that narrows the names while typing
import { startSite } from "./site.js"

startSite()
const finder = document.querySelector("[data-finder]"),
    input = finder.querySelector("input"),
    rows = [...finder.querySelectorAll("[data-words]")],
    none = finder.querySelector("[data-none]")
input.addEventListener("input", () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
    for (const row of rows) row.hidden = !words.every((word) => row.dataset.words.includes(word))
    none.textContent = rows.some((row) => !row.hidden) ? "" : "Nothing in the box by that name"
})
