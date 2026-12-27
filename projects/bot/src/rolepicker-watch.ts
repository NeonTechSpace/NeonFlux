import { ROLE_PICKER_SNAPSHOT_MS } from "@neonflux/contracts/role-picker"
import { Clock, Effect, type Context, type Scope } from "effect"
import { forkContained } from "./contained.ts"
import type { RolePickerStore } from "./rolepicker-store.ts"

/** Changes that follow each other this closely, such as several picks on the website, are told once */
const SETTLE_MS = 700
/** The members whose roles the website shows at once. The one it read longest ago is given up first */
const WATCHED = 500

export type RolePickerWatch = ReturnType<typeof createRolePickerWatch>
/**
 * Keeps the roles on an open role page right. The website shows what the bot last read of a member. While that is fresh, a role picked in chat or
 * given by staff is told to it as well. Everyone else's role changes cost no backend call
 */
export function createRolePickerWatch(store: RolePickerStore, serverId: string) {
    const members = new Map<string, { until: number; told: string; now?: readonly string[]; waiting?: boolean }>()
    let scope: Scope.Scope | undefined, services: Context.Context<never> | undefined
    const mark = (roleIds: readonly string[]) => [...roleIds].sort().join()
    const tell = (userId: string) =>
        Effect.gen(function* () {
            yield* Effect.sleep(SETTLE_MS)
            const member = members.get(userId)
            if (!member) return
            member.waiting = false
            const roleIds = member.now
            if (!roleIds || mark(roleIds) === member.told) return
            member.told = mark(roleIds)
            yield* store.observe({ serverId, userId, roleIds: [...roleIds] })
        })
    return {
        start: Effect.gen(function* () {
            scope = yield* Effect.scope
            services = yield* Effect.context<never>()
        }),
        /** The website was told these roles just now */
        shown: (userId: string, roleIds: readonly string[]) =>
            Effect.map(Clock.currentTimeMillis, (now) => {
                const before = members.get(userId)
                members.delete(userId)
                members.set(userId, { ...before, until: now + ROLE_PICKER_SNAPSHOT_MS, told: mark(roleIds) })
                if (members.size > WATCHED) members.delete(members.keys().next().value!)
            }),
        /** Fluxer says the member has these roles now */
        changed: (userId: string, roleIds: readonly string[]) =>
            Effect.gen(function* () {
                const member = members.get(userId)
                if (!member) return
                if ((yield* Clock.currentTimeMillis) >= member.until) {
                    members.delete(userId)
                    return
                }
                member.now = roleIds
                if (member.waiting) return
                member.waiting = true
                yield* forkContained(tell(userId), "The website could not be told about changed roles", scope, services)
            }),
    }
}
