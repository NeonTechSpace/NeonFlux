/** The conductor of Fluxerly.js wakes up when he comes near, and rests while he is out of sight */
export function wakeConductor() {
    const place = document.getElementById("fluxerly")
    if (!place) return
    let face = null
    new IntersectionObserver(
        ([entry]) => {
            if (entry.isIntersecting)
                face ??= import("./fluxerly-mascot.js").then(({ mountFluxerlyMascot }) => mountFluxerlyMascot(place))
            void face?.then((made) => made?.setPaused(!entry.isIntersecting)).catch(() => {})
        },
        { rootMargin: "240px 0px" },
    ).observe(place)
}
