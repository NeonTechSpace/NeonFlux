// The animations switch in the bar of every page, and the one choice it remembers for the whole site
const root = document.documentElement

export const isStill = () => root.hasAttribute("data-still")

/** "on", "off" or null while nobody has chosen */
export const remembered = () => {
    try {
        return localStorage.getItem("nf.motion")
    } catch {
        // Storage is blocked, a choice lasts for its page
        return null
    }
}

/** Runs the switch. `onChange` hears every change, and `show` brings the switch in line after the page changed by itself */
export function startMotion(onChange) {
    const button = document.getElementById("tog")
    const show = () => button.setAttribute("aria-checked", String(!isStill()))
    const set = (still) => {
        if (still !== isStill()) {
            root.toggleAttribute("data-still", still)
            onChange?.()
        }
        show()
    }
    show()
    button.addEventListener("click", () => {
        const still = !isStill()
        try {
            localStorage.setItem("nf.motion", still ? "off" : "on")
        } catch {
            // The choice lasts for this page
        }
        set(still)
    })
    // The browser brings a page back as it was left, and the choice may have changed on another one since
    addEventListener("pageshow", (event) => {
        const choice = event.persisted && remembered()
        if (choice) set(choice !== "on")
    })
    return show
}
