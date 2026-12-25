import {
    LinkPreviewResult,
    type LinkPreviewGetRequest,
    type LinkPreviewManageRequest,
} from "@neonflux/contracts/link-previews"
import { Data, Effect, Schema } from "effect"
import { createBackendRequest, failureFields } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"

export class LinkPreviewStoreError extends Data.TaggedError("LinkPreviewStoreError")<{
    readonly operation: string
    readonly status: number | null
}> {}
export interface LinkPreviewStore {
    get(input: LinkPreviewGetRequest): Effect.Effect<LinkPreviewResult, LinkPreviewStoreError>
    manage(input: LinkPreviewManageRequest): Effect.Effect<LinkPreviewResult, LinkPreviewStoreError>
}
export function createLinkPreviewStore(config: BackendConfig): LinkPreviewStore {
    const request = createBackendRequest(config)
    const call = (operation: string, input: unknown) =>
        request(`/links/${operation}`, input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(LinkPreviewResult, { onExcessProperty: "error" })),
            Effect.mapError((error) => new LinkPreviewStoreError({ operation, status: failureFields(error).status })),
        )
    return { get: (input) => call("get", input), manage: (input) => call("manage", input) }
}
