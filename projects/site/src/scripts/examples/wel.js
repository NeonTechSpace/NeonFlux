import { restart } from "./kit.js"

export default function start(root) {
    const input = root.querySelector("[data-name-in]"),
        verdict = root.querySelector("[data-verdict]"),
        steps = [...root.querySelectorAll(".ticks-list button")],
        scene = root.closest("[data-door]") ?? root
    // The role comes once and stays, also when a member drops the role that ticked a step. Another name is another member
    let finished = false
    const show = () => {
        const done = steps.filter((step) => step.getAttribute("aria-pressed") === "true").length,
            name = input.value.trim() || "Someone new"
        finished ||= done === steps.length
        // The field is exactly as wide as the name in it
        input.parentElement.dataset.grow = input.value || " "
        verdict.textContent = finished ? `${name} got the Settled role` : ""
        verdict.dataset.kind = finished ? "good" : ""
        scene.style.setProperty("--open", String(done / steps.length))
    }
    input.addEventListener("input", () => {
        finished = false
        for (const step of steps) step.setAttribute("aria-pressed", "false")
        show()
    })
    for (const step of steps)
        step.addEventListener("click", () => {
            step.setAttribute("aria-pressed", String(step.getAttribute("aria-pressed") !== "true"))
            const before = finished
            show()
            if (finished && !before) restart(verdict, "new")
        })
    // A name typed before this script arrived counts too
    if (input.value !== input.defaultValue) show()
}
