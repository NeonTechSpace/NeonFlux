// One excerpt at a time, chosen by its claim
export function startProof(root) {
    const tabs = [...root.querySelectorAll('[role="tab"]')]
    const choose = (tab) => {
        for (const other of tabs) {
            const on = other === tab
            other.setAttribute("aria-selected", String(on))
            other.tabIndex = on ? 0 : -1
            document.getElementById(other.getAttribute("aria-controls")).hidden = !on
        }
    }
    for (const tab of tabs) {
        tab.addEventListener("click", () => choose(tab))
        tab.addEventListener("keydown", (event) => {
            const at = tabs.indexOf(tab),
                to = {
                    ArrowDown: at + 1,
                    ArrowRight: at + 1,
                    ArrowUp: at - 1,
                    ArrowLeft: at - 1,
                    Home: 0,
                    End: tabs.length - 1,
                }[event.key]
            if (to === undefined) return
            event.preventDefault()
            const next = tabs[(to + tabs.length) % tabs.length]
            next.focus()
            choose(next)
        })
    }
}
