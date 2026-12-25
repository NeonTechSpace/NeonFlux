// Where links to the former homepage's parts lead today
const parts = {
    "#wk": "#evening",
    "#guard": "#evening",
    "#try": "#evening",
    "#board": "#evening",
    "#more": "/features/",
    "#faq": "/docs/questions/",
    "#fluxerly": "#run",
    "#end": "#run",
    "#home": "/",
}

/** The new address for an old hash, or undefined when it still names a part of the page. `links` are the things in the box */
export function movedTo(hash, links) {
    const old = /^#f-(.+)$/.exec(hash)?.[1]
    if (!old) return parts[hash]
    return links.find((link) => link.dataset.key === old || link.pathname === `/features/${old}/`)?.pathname
}
