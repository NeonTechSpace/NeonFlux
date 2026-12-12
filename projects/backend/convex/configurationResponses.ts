import type { MutationCtx } from "./_generated/server.js"
import { ResponseConfigurationOperation } from "@neonflux/contracts/responses"
import { responseOperation } from "./responseDomain.ts"
import { applyResponseManagement } from "./responses.ts"
import { decode } from "./validation.ts"

export function responseConfigurationOperation(value: unknown): ResponseConfigurationOperation {
    const input = decode(ResponseConfigurationOperation, value, "Invalid definition")
    return {
        kind: input.kind,
        operation: responseOperation(input.operation),
    } as ResponseConfigurationOperation
}
export async function applyResponseConfiguration(
    ctx: MutationCtx,
    serverId: string,
    input: ResponseConfigurationOperation,
    now: number,
) {
    return applyResponseManagement(ctx, { serverId, ...input }, now)
}
