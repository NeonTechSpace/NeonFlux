// The lamps of the painted objects. Each is dark until its object and its light are both here, comes on by itself now and then in its own way,
// see styles/lamp.css, and stays on while it is pointed at. Nothing of it runs here in between
export function lightLamps() {
    for (const [order, lamp] of document.querySelectorAll(".lamp").entries()) {
        // Where many objects stand side by side, such as in the menu, a lamp only comes on by the stylesheet, while its object is pointed at
        if (lamp.closest("[data-lit-when-pointed-at]")) continue
        const pictures = [lamp.previousElementSibling, lamp]
        const light = () => {
            if (pictures.every((picture) => picture.complete && picture.naturalWidth > 0)) lamp.dataset.on = ""
        }
        for (const picture of pictures) picture.addEventListener("load", light)
        // So the lamps of one page never come on together
        lamp.style.animationDelay = `${String((order % 5) * 1.1)}s`
        light()

        const place = lamp.closest("a, button, .lamplit")
        // A fire never goes out, so it only settles down again
        const rest = lamp.dataset.burns === "flickers" ? 0.9 : 0
        let leaving
        place.addEventListener("pointerenter", () => {
            if (lamp.dataset.on === undefined) return
            const now = getComputedStyle(lamp).opacity
            leaving?.cancel()
            lamp.dataset.held = ""
            lamp.animate([{ opacity: now }, { opacity: 1 }], {
                duration: 260,
                easing: "cubic-bezier(0.2, 0.7, 0.2, 1)",
            })
        })
        place.addEventListener("pointerleave", () => {
            if (lamp.dataset.held === undefined) return
            leaving = lamp.animate([{ opacity: getComputedStyle(lamp).opacity }, { opacity: rest }], {
                duration: 800,
                easing: "ease-in-out",
            })
            // From there, it goes on in its own rhythm. One that went dark stays so for a while first
            leaving.finished.then(
                () => {
                    lamp.style.animationDelay = rest ? "0s" : "4s"
                    delete lamp.dataset.held
                },
                () => {},
            )
        })
    }
}
