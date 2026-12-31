import assert from "node:assert/strict"
import test from "node:test"
import { createGrip } from "../src/scripts/flux/grip.js"

/** A button that hears what a hand does, without a page */
const setUp = ({ free = () => true, room = 1 } = {}) => {
    const heard = {}
    const button = {
        addEventListener: (name, listen) => (heard[name] = listen),
        setAttribute() {},
        removeAttribute() {},
        setPointerCapture() {},
    }
    const grip = createGrip(button, { scale: () => 100, room: () => room, free })
    const hand = (name, x = 0, y = 0) => heard[name]({ pointerId: 1, button: 0, clientX: x, clientY: y })
    const after = (seconds) => {
        let at
        for (let i = 0; i < seconds * 60; i++) at = grip.step(1 / 60)
        return at
    }
    return { grip, hand, after }
}

test("A box that is taken sideways follows the hand, and is home again half a second after it was let go", () => {
    const { grip, hand, after } = setUp()
    hand("pointerdown")
    hand("pointermove", 40, -20)
    assert.ok(after(0.1).x > 0.25, "it is with the hand within a tenth of a second")
    hand("pointerup")
    const home = after(0.5)
    assert.ok(Math.abs(home.x) < 0.02 && Math.abs(home.y) < 0.02, `it still stands at ${home.x}, ${home.y}`)
    assert.equal(grip.wasGrip(), true, "the click after a grip opens nothing")
    assert.equal(grip.wasGrip(), false, "the next click is a tap again")
})

test("A tap that trembles and a finger that scrolls do not take the box", () => {
    const { grip, hand, after } = setUp()
    for (const [x, y] of [
        [6, 2],
        [12, 60],
    ]) {
        hand("pointerdown")
        hand("pointermove", x, y)
        assert.equal(after(0.2).x, 0)
        hand("pointerup")
        assert.equal(grip.wasGrip(), false)
    }
})

test("The box never leaves its room or sinks into the ground, and an open one cannot be taken", () => {
    const { hand, after } = setUp({ room: 0.5 })
    hand("pointerdown")
    hand("pointermove", 4000, 3000)
    const { x, y } = after(1)
    assert.ok(x <= 0.5 && x > 0.45 && y >= -0.06)
    const open = setUp({ free: () => false })
    open.hand("pointerdown")
    open.hand("pointermove", 80, 0)
    assert.equal(open.after(0.2).x, 0)
})
