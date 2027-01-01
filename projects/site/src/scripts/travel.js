// Runs in the head of every page, before its first paint, because the browser asks for the names of the parts that early.
// styles/travel.css says how they move
;(() => {
    const still = () => document.documentElement.hasAttribute("data-still")
    addEventListener("pageswap", ({ viewTransition }) => {
        if (!viewTransition) return
        if (still()) return viewTransition.skipTransition()
        // The text that leaves fades where it stands. An object the reader has scrolled past stays behind instead of flying in
        document.getElementById("content")?.style.setProperty("view-transition-name", "leaving")
        for (const art of document.querySelectorAll(".f-art, .prose-overview > *, .way > img")) {
            const { top, bottom } = art.getBoundingClientRect()
            if (bottom < 0 || top > innerHeight) art.style.viewTransitionName = "none"
        }
    })
    addEventListener("pagereveal", ({ viewTransition }) => {
        if (!viewTransition) return
        if (still()) return viewTransition.skipTransition()
        const from = globalThis.navigation?.activation?.from?.url
        if (!from || !viewTransition.types) return
        const guides = [...document.querySelectorAll("#scroll a")].map((link) => link.pathname),
            was = guides.indexOf(new URL(from).pathname),
            is = guides.indexOf(location.pathname)
        if (was >= 0 && is >= 0 && was !== is) viewTransition.types.add(is > was ? "down" : "up")
    })
    // Back from the browser's page cache, every part has its own name again
    addEventListener("pageshow", ({ persisted }) => {
        if (!persisted) return
        for (const part of document.querySelectorAll('[style*="view-transition-name"]'))
            part.style.viewTransitionName = ""
    })
})()
