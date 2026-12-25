export default function start(root) {
    const worn = root.querySelector("[data-worn]"),
        tags = [...root.querySelectorAll(".label-tag")]
    const on = (tag) => tag.getAttribute("aria-pressed") === "true"
    for (const tag of tags)
        tag.addEventListener("click", () => {
            const next = !on(tag),
                menu = tag.closest("fieldset")
            if (next && menu.dataset.kind === "single")
                for (const other of menu.querySelectorAll(".label-tag")) other.setAttribute("aria-pressed", "false")
            tag.setAttribute("aria-pressed", String(next))
            worn.textContent = ["Member", ...tags.filter(on).map((item) => item.dataset.role)].join(", ")
        })
}
