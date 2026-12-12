import test from "node:test"
import assert from "node:assert/strict"
import { lookup } from "./feature.mjs"
import { navigation, searchSections } from "../web/src/dashboard-location.ts"

test("Every manager section resolves to a dashboard form, backend and an existing public guide", () => {
    for (const [, items] of navigation)
        for (const [id] of items) {
            const { files } = lookup(id)
            for (const area of ["backend/convex/", "web/src/", "site/content/"])
                assert.ok(
                    files.some((path) => path.startsWith(area)),
                    id,
                )
        }
    const welcome = lookup(searchSections("welcome")[0])
    assert.equal(welcome.tool, "neonflux_apply_config")
    assert.ok(welcome.tests.some((p) => p.startsWith("web/tests/")))
    assert.ok(welcome.files.includes("contracts/src/greetings.ts"))
})
