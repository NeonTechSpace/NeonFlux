/**
 * The conductors of Fluxerly.js on a page wake up more than a screen before anybody gets to them, so nobody sees a picture turn into a living
 * one. They stay awake from then on, and only move while they are on screen
 */
export function wakeConductor() {
    for (const place of document.querySelectorAll("[data-conductor]")) {
        const near = new IntersectionObserver(
            ([entry]) => {
                if (!entry.isIntersecting) return
                near.disconnect()
                import("./fluxerly-mascot.js")
                    .then(({ mountFluxerlyMascot }) => mountFluxerlyMascot(place))
                    .catch((error) => console.warn("The conductor stays a picture", error))
            },
            { rootMargin: "120% 0px" },
        )
        near.observe(place)
    }
}
