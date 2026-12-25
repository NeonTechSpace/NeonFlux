// Starts the working example of a feature page when it comes near
const examples = import.meta.glob("./examples/*.js")

export function startExamples(scope = document) {
    // The first thing to press glows until it was pressed
    scope.addEventListener("click", (event) => event.target.closest?.(".glow")?.classList.remove("glow"))
    const near = new IntersectionObserver(
        (entries) => {
            for (const { isIntersecting, target } of entries) {
                if (!isIntersecting) continue
                near.unobserve(target)
                const root = target.querySelector("[data-ex]")
                void examples[`./examples/${root.dataset.ex}.js`]?.().then((example) => example.default(root))
            }
        },
        { rootMargin: "600px 0px" },
    )
    // The section is watched, since some layouts dissolve the example's own box into the section's grid
    for (const example of scope.querySelectorAll("[data-ex]")) near.observe(example.closest("section"))
}
