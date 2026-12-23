// Only finish an upward scroll that stopped with part of the last hero step visible.
// The measured edges can land between CSS pixels on zoomed and mobile screens.
export function shouldReturnToHero(fromY, y, heroEnd, restTop, followingTarget) {
    return !followingTarget && y < fromY && y > heroEnd + 2 && y < restTop - 2
}
