// The way of the current down the homepage: Out of the portal behind the box, behind the evening, past the code as one thin
// thread and into the ground of the footer. While the evening plays, the area at work gives it its color
const BLUE = [0.43, 0.63, 1],
    VIOLET = [0.72, 0.5, 1],
    PINK = [0.93, 0.52, 0.86]
let places = null,
    toward = VIOLET,
    work = [...VIOLET]

/** The color of the area whose feature is at work, as three numbers from 0 to 1, or null for the current's own */
export const areaLight = (color) => {
    toward = color ?? VIOLET
}

/** Where the parts of the page are. Read once and again only when their size changes */
export function measure() {
    const find = (selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect()
        return (
            box && {
                top: box.top + scrollY,
                bottom: box.bottom + scrollY,
                left: box.left,
                right: box.right,
                wide: box.width,
                high: box.height,
            }
        )
    }
    places = {
        window: find("#evening .window"),
        proof: find("#proof"),
        origin: find("#fluxerly"),
        door: find("#fluxerly .doorway"),
        run: find("#run"),
        foot: find(".foot"),
    }
}

/** Where the door of the part about Fluxerly stands in the page */
export function doorway() {
    if (!places) measure()
    return places.door
}

export function followPage({
    current,
    size,
    time,
    dt,
    top,
    clip,
    pointer,
    ripple,
    unit,
    disc,
    glow,
    flows,
    stars = 0,
}) {
    if (!places) measure()
    const { window: talk, proof, origin, run, foot } = places,
        { width } = size
    work = work.map((part, i) => part + (toward[i] - part) * (1 - Math.exp(-dt * 1.6)))
    const paint = ([r, g, b]) => ({ r, g, b })
    const slim = width < 700,
        body = Math.min(190, width * (slim ? 0.2 : 0.1))
    const from = disc ? top + disc.y + disc.ry * 0.8 : talk.top - 260
    const points = [
        { y: from - 40, x: disc ? disc.x + disc.rx * 0.1 : width * 0.56, wide: body * 0.5, strong: 0, ...paint(BLUE) },
        {
            y: from + 60,
            x: disc ? disc.x + disc.rx * 0.2 : width * 0.6,
            wide: body * 0.8,
            strong: flows,
            ...paint(VIOLET),
        },
        {
            y: talk.top + talk.high * 0.12,
            x: slim ? width * 0.86 : Math.min(width - body * 0.6, talk.right + body * 0.1),
            wide: body * 1.15,
            strong: 1.1 * flows,
            ...paint(work),
        },
        { y: talk.top + talk.high * 0.52, x: width * 0.5, wide: body * 1.7, strong: 1.05, ...paint(work) },
        {
            y: talk.top + talk.high * 0.94,
            x: slim ? width * 0.1 : Math.max(body * 0.6, talk.left - body * 0.1),
            wide: body * 1.2,
            strong: 1.1,
            ...paint(work),
        },
        {
            y: proof.top + proof.high * 0.1,
            x: width * (slim ? 0.12 : 0.1),
            wide: body * 0.5,
            strong: 0.8,
            ...paint(VIOLET),
        },
        {
            y: proof.top + proof.high * 0.5,
            x: width * (slim ? 0.05 : 0.055),
            wide: body * 0.2,
            strong: 0.7,
            ...paint(BLUE),
        },
        { y: proof.bottom, x: width * (slim ? 0.14 : 0.12), wide: body * 0.42, strong: 0.8, ...paint(BLUE) },
        // Between the words about Fluxerly and the door of its conductor
        {
            y: origin.top + origin.high * 0.5,
            x: width * (slim ? 0.03 : 0.51),
            wide: body * 0.5,
            strong: 0.8,
            ...paint(VIOLET),
        },
        { y: run.top + run.high * 0.42, x: width * 0.42, wide: body * 1, strong: 1, ...paint(VIOLET) },
        { y: foot.top - 60, x: width * 0.5, wide: Math.min(width * 0.36, body * 2.6), strong: 1.1, ...paint(PINK) },
        { y: foot.top + 80, x: width * 0.5, wide: Math.min(width * 0.44, body * 3.4), strong: 1, ...paint(BLUE) },
    ]
    // The ring moves with the stage, so the first points may pass the ones that stand still
    for (let i = 1; i < points.length; i++) points[i].y = Math.max(points[i].y, points[i - 1].y + 24)
    current.draw({ time, points, top, clip, unit, pointer, ripple, disc, glow, stars })
}
