import {
    ROLE_PICKER_MENUS,
    ROLE_PICKER_ROLES,
    RolePickerCompleteResult,
    RolePickerFailResult,
    RolePickerObserveResult,
    RolePickerOffer,
    RolePickerReadyResult,
    RolePickerStartResult,
    RolePickerState,
    type RolePickerCompleteRequest,
    type RolePickerFailRequest,
    type RolePickerManageRequest,
    type RolePickerObserveRequest,
    type RolePickerOfferRequest,
    type RolePickerQueryRequest,
    type RolePickerReadyRequest,
    type RolePickerRoleDisplay,
    type RolePickerStartRequest,
} from "@neonflux/contracts/role-picker"
import { MEMBER_ACCESS_ROLES, MEMBER_ACCESS_USERS } from "@neonflux/contracts/shared"
import { Data, Effect, Schema } from "effect"
import { createBackendRequest, failureFields, refusedReason } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"
import { clip } from "./reply-style.ts"

/** The server's role names and colors from a native read the bot already made, without the everyone role. The backend keeps menu roles only */
export function rolePickerDisplay(
    serverId: string,
    roles: readonly { id: string; name: string; color: number }[],
): RolePickerRoleDisplay[] {
    return roles
        .filter((role) => role.id !== serverId)
        .map((role) => ({
            roleId: role.id,
            name: clip(role.name, 100, ""),
            color: Number.isSafeInteger(role.color) && role.color >= 0 && role.color <= 0xffffff ? role.color : 0,
        }))
}
export class RolePickerStoreError extends Data.TaggedError("RolePickerStoreError")<{
    readonly operation: string
    readonly status: number | null
    readonly code?: string
    readonly reason?: string
}> {}
export interface RolePickerStore {
    manage(input: RolePickerManageRequest): Effect.Effect<RolePickerState, RolePickerStoreError>
    settings(input: RolePickerQueryRequest): Effect.Effect<RolePickerState, RolePickerStoreError>
    offer(input: RolePickerOfferRequest): Effect.Effect<RolePickerOffer, RolePickerStoreError>
    ready(input: RolePickerReadyRequest): Effect.Effect<RolePickerReadyResult, RolePickerStoreError>
    start(input: RolePickerStartRequest): Effect.Effect<RolePickerStartResult, RolePickerStoreError>
    complete(input: RolePickerCompleteRequest): Effect.Effect<RolePickerCompleteResult, RolePickerStoreError>
    fail(input: RolePickerFailRequest): Effect.Effect<RolePickerFailResult, RolePickerStoreError>
    observe(input: RolePickerObserveRequest): Effect.Effect<RolePickerObserveResult, RolePickerStoreError>
}
export function createRolePickerStore(config: BackendConfig): RolePickerStore {
    const request = createBackendRequest(config)
    const call = <A>(
        operation: string,
        input: unknown,
        schema: Schema.Codec<A>,
        matches: (value: A) => boolean = () => true,
    ) =>
        request(`/rolepicker/${operation}`, input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })),
            Effect.filterOrFail(matches, () => new RolePickerStoreError({ operation, status: null })),
            Effect.mapError((error) => new RolePickerStoreError({ operation, ...failureFields(error) })),
        )
    const sameJob = (input: { jobId: string; actorId?: string }) => (value: { job: { id: string; actorId: string } }) =>
        value.job.id === input.jobId && (input.actorId === undefined || value.job.actorId === input.actorId)
    return {
        manage: (input) => call("manage", input, RolePickerState),
        settings: (input) => call("settings", input, RolePickerState),
        offer: (input) => call("offer", input, RolePickerOffer),
        ready: (input) =>
            call(
                "ready",
                input,
                RolePickerReadyResult,
                (value) =>
                    new Set(value.jobs.map((job) => job.id)).size === value.jobs.length &&
                    value.jobs.every((job) => job.state === "queued"),
            ),
        start: (input) =>
            call(
                "start",
                input,
                RolePickerStartResult,
                (value) => sameJob(input)(value) && (!value.proceed || value.job.state === "queued"),
            ),
        complete: (input) => call("complete", input, RolePickerCompleteResult, sameJob(input)),
        fail: (input) => call("fail", input, RolePickerFailResult),
        observe: (input) => call("observe", input, RolePickerObserveResult),
    }
}
export function rolePickerErrorMessage(error: RolePickerStoreError) {
    const refused = refusedReason(error)
    if (refused) return refused
    if (error.code === "ROLE_NOT_ELIGIBLE")
        return "Choose a role below the NeonFlux role and your own highest role, with only ordinary member permissions and not a staff role"
    if (error.status === 403)
        return "Only the server owner or an administrator can change the role picker, and only one current server's roles qualify. At DEFCON 1 only turning it off or removing a menu works"
    if (error.status === 404) return "That menu was not found. Use !rolepicker menu list"
    if (error.status === 409)
        return "That conflicts with the current menus. Each menu name and role can appear once, and settings may have changed on the website. Check !rolepicker menu list and try again"
    if (error.status === 429) return `The menu limit was reached. A server can have ${ROLE_PICKER_MENUS} menus`
    if (error.status === 400)
        return `Check the command. The menus hold at most ${ROLE_PICKER_ROLES} roles together, descriptions have up to 200 characters and access lists hold up to ${MEMBER_ACCESS_ROLES} roles or ${MEMBER_ACCESS_USERS} members each`
    return "The role picker settings could not be read or saved. Try again shortly"
}
