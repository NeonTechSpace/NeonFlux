/** Puts the shadows of the footer under those who stand on the ground, who are part of the page above it on the homepage. The shadows lie in
 *  a layer cut to the shape of the ground, so nothing of them falls on what is behind the horizon */
export function layShades() {
    const layer = document.querySelector("[data-shades]")
    const shades = [...layer.querySelectorAll("[data-shade]")]
    const figures = [...document.querySelector("[data-on-ground]").children]
    const watch = new ResizeObserver(() => {
        const ground = layer.getBoundingClientRect()
        const places = figures.map((figure) => figure.getBoundingClientRect())
        for (const [i, { left, top, width, height }] of places.entries())
            shades[i].style.cssText =
                `left:${left - ground.left}px;top:${top - ground.top}px;width:${width}px;height:${height}px`
    })
    for (const element of [layer, ...figures]) watch.observe(element)
}
