import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { render } from "./play-harness.ts"

test("A failed comparison of an element names it in a line instead of printing the whole page", () => {
    const rows = Array.from({ length: 40 }, (_, index) => createElement("li", { key: index }, `Row ${index}`)),
        ui = render(createElement("ul", null, rows)),
        [first, second] = ui.getAllByRole("listitem")
    const message = (check: () => void) => {
        try {
            check()
        } catch (error) {
            return (error as Error).message
        }
        return assert.fail("The comparison did not fail")
    }
    assert.match(
        message(() => assert.equal(first, null)),
        /<li> #1 Row 0/,
    )
    assert.ok(message(() => assert.deepEqual([first, second], [first])).length < 500)
    assert.equal(ui.getAllByRole("listitem")[0], first)
    assert.notEqual(first, second)
    assert.deepEqual(ui.getAllByRole("listitem").slice(0, 2), [first, second])
})
