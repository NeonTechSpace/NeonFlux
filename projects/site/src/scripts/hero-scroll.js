// A slow frame can outlast the usual step timeout before smooth scrolling even
// starts. Keep a crossing active until it arrives, moves away or is cancelled.
export function heroTargetDeadline(target, from, heroEnd, stepDeadline) {
    return target === 4 || (target === 3 && from > heroEnd + 2) ? Infinity : stepDeadline
}

// Decide before the browser moves. Use the same two-pixel tolerance for fractional
// layout measurements at both ends of a transition.
export function heroScrollAction(y, delta, heroEnd, restTop, target) {
    if ((target === 3 && y > heroEnd + 2) || (target === 4 && y < restTop - 2)) return "hold"
    if (y <= heroEnd + 2) return "step"
    if (delta > 0) return y >= restTop - 2 ? "native" : "rest"
    // A fling that clears the whole transition must never get pulled back down.
    if (y > restTop + 2 && (y + delta > restTop + 2 || y + delta <= heroEnd + 2)) return "native"
    return "hero"
}
