// Folding phones change width in the middle of a page. This remembers the block under the reader's eyes and brings it back
// to the same height afterwards, so opening or closing the phone never loses the place

const blocks = "main :is(h1, h2, h3, h4, p, li, pre, tr, dt, dd, summary, input, img)"

/** Picks the smallest block around the reading line, or the nearest one, with how far through it the line runs */
export function markAt(line, boxes) {
    let best = null
    for (const { element, top, height } of boxes) {
        if (height <= 0) continue
        const away = line < top ? top - line : Math.max(0, line - top - height)
        if (!best || away < best.away || (away === best.away && height < best.height))
            best = { element, away, height, part: Math.max(0, Math.min(1, (line - top) / height)) }
    }
    return best
}

export function keepPlace({ skip = () => false } = {}) {
    let mark = null,
        width = innerWidth,
        idle = 0,
        restoring = 0,
        placed = -1
    const line = () => innerHeight * 0.3
    const note = () => {
        if (restoring || innerWidth !== width) return
        const boxes = []
        for (const element of document.querySelectorAll(blocks)) {
            const box = element.getBoundingClientRect()
            if (box.bottom > 0 && box.top < innerHeight) boxes.push({ element, top: box.top, height: box.height })
        }
        mark = skip() || scrollY < 40 ? null : markAt(line(), boxes)
    }
    const restore = () => {
        if (!mark?.element.isConnected || skip()) return
        const box = mark.element.getBoundingClientRect()
        if (box.height > 0) scrollBy({ top: box.top + box.height * mark.part - line(), behavior: "instant" })
        placed = scrollY
    }
    addEventListener(
        "scroll",
        () => {
            // The mark only moves when the reader does, so opening and closing the phone in turn never drifts
            if (Math.abs(scrollY - placed) < 2) return
            clearTimeout(idle)
            idle = setTimeout(note, 140)
        },
        { passive: true },
    )
    addEventListener("resize", () => {
        if (innerWidth === width) return
        width = innerWidth
        clearTimeout(idle)
        clearTimeout(restoring)
        requestAnimationFrame(() => requestAnimationFrame(restore))
        // Pictures and wrapped lines may settle a moment later
        restoring = setTimeout(() => {
            restore()
            restoring = 0
        }, 260)
    })
    idle = setTimeout(note, 600)
}
