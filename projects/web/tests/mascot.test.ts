import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { act, fireEvent, render } from "./play-harness.ts"
import { NeonFluxMascot } from "../src/neonflux-art.tsx"

test("Quick presses give the robot one hop, which plays to its end, and it hops again after a short rest", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    let hops = 0
    // Only a browser that can move things has these
    const element = window.Element.prototype as unknown as Record<string, unknown>
    Object.assign(globalThis, { Element: window.Element })
    element.getAnimations = () => []
    element.animate = () => (hops++, {})
    t.after(() => {
        delete element.getAnimations
        delete element.animate
        delete (globalThis as { Element?: unknown }).Element
    })
    const robot = render(createElement(NeonFluxMascot, { interactive: true })).getByRole("button", {
            name: "Wind up NeonFlux",
        }),
        press = (times: number) => Array.from({ length: times }, () => fireEvent.click(robot)),
        pass = (ms: number) => act(async () => t.mock.timers.tick(ms))
    press(10)
    assert.equal(hops, 1)
    assert.ok(robot.classList.contains("is-boing"))
    await pass(760)
    assert.equal(robot.classList.contains("is-boing"), false)
    press(3)
    assert.equal(hops, 1, "It rests")
    await pass(240)
    press(3)
    assert.equal(hops, 2)
})
