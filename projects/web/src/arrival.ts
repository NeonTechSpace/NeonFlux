/** The page that opens takes up the light of what led there, see shell.css */
export function carryLight(): void {
    const root = document.documentElement
    root.dataset.arrived = ""
    setTimeout(() => delete root.dataset.arrived, 900)
}

/** The website's ticket leads to the settings of tickets with this mark, which goes once it was seen */
export function lightArrival(): void {
    const { location, history } = window
    if (location.hash !== "#ticket") return
    history.replaceState(history.state, "", location.pathname + location.search)
    carryLight()
}
