/** The conductors of Fluxerly.js on a page wake up when they come near, and rest while they are out of sight */
export function wakeConductor() {
    for (const place of document.querySelectorAll("[data-conductor]")) {
        let face = null
        new IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting)
                    face ??= import("./fluxerly-mascot.js").then(({ mountFluxerlyMascot }) =>
                        mountFluxerlyMascot(place),
                    )
                void face?.then((made) => made?.setPaused(!entry.isIntersecting)).catch(() => {})
            },
            { rootMargin: "240px 0px" },
        ).observe(place)
    }
}
