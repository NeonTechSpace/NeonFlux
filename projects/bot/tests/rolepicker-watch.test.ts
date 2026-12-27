import assert from "node:assert/strict"
import test from "node:test"
import type { RolePickerObserveRequest } from "@neonflux/contracts/role-picker"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import type { RolePickerStore } from "../src/rolepicker-store.ts"
import { createRolePickerWatch } from "../src/rolepicker-watch.ts"

test("An open role page hears about roles that change elsewhere, once they settled and only while it shows them", async () => {
    const told: RolePickerObserveRequest[] = []
    const store = {
        observe: (input: RolePickerObserveRequest) =>
            Effect.sync(() => {
                told.push(input)
                return null
            }),
    } as unknown as RolePickerStore
    await Effect.runPromise(
        Effect.gen(function* () {
            const watch = createRolePickerWatch(store, "10")
            yield* watch.start
            const after = (ms: number) => TestClock.adjust(ms).pipe(Effect.andThen(Effect.sync(() => told.splice(0))))
            yield* watch.changed("1", ["40"])
            assert.deepEqual(yield* after(5000), [], "nobody looks at this member's roles")
            yield* watch.shown("1", ["40"])
            // Two reactions in chat, one right after the other
            yield* watch.changed("1", ["40", "41"])
            yield* watch.changed("1", ["40", "41", "42"])
            assert.deepEqual(yield* after(5000), [{ serverId: "10", userId: "1", roleIds: ["40", "41", "42"] }])
            // A pick on the website: Fluxer says so first, and then the page is told by the pick itself
            yield* watch.changed("1", ["42"])
            yield* watch.shown("1", ["42"])
            assert.deepEqual(yield* after(5000), [], "the page knows it already")
            yield* watch.changed("2", ["42"])
            assert.deepEqual(yield* after(600000), [], "another member")
            yield* watch.changed("1", [])
            assert.deepEqual(yield* after(5000), [], "the page reads the roles again by itself after ten minutes")
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    )
})
